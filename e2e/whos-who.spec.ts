import type { Frame, Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { A11Y_MODES, checkAccessibility, runAxeScan, runThemeMatrixAxeSweep } from './a11y';
import { expect, test } from './fixtures';
import { closeReadingSettings, openReadingSettings, selectReadingLayout, toggleWhosWho } from './toolbar-helpers';

/**
 * Builds an offline public-domain EPUB fixture based on Robert Louis Stevenson's
 * Treasure Island (1883, not in PDNC).
 *
 * Chapter 1 introduces Jim Hawkins (Jim), Billy Bones (Captain Bones), and
 * Dr. Livesey (Doctor Livesey).
 * Chapter 2 introduces Long John Silver (Silver, John Silver) and Squire
 * Trelawney (Trelawney), and brings back Jim Hawkins and Dr. Livesey.
 */
function createTreasureIslandEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:77777777-8888-4999-8aaa-bbbbbbbbbbbb</dc:identifier>
    <dc:title>Treasure Island</dc:title>
    <dc:creator>Robert Louis Stevenson</dc:creator>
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
        <li><a href="chapter1.xhtml">Chapter 1: At the Benbow Inn</a></li>
        <li><a href="chapter2.xhtml">Chapter 2: At the Bristol Docks</a></li>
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
    <p>"Bring me a glass of rum, lad," said Billy Bones, and Jim hurried to obey. Captain Bones paced the parlor floor and sang of fifteen men on a dead man's chest.</p>
    <p>That evening Dr. Livesey rode up from the village. Doctor Livesey examined the innkeeper and warned Billy Bones to keep his temper in check.</p>
    <p>"You are a bold fellow, Billy Bones," said Dr. Livesey calmly. Jim Hawkins stood beside Dr. Livesey until Captain Bones fell silent.</p>
  </body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2: At the Bristol Docks</title></head>
  <body>
    <h1>Chapter 2: At the Bristol Docks</h1>
    <p>Weeks later, Squire Trelawney greeted Jim Hawkins and Dr. Livesey along the busy quays of Bristol.</p>
    <p>"I have hired the finest ship and cook in England," declared Squire Trelawney. Trelawney pointed toward a tall, cheerful man leaning on a crutch.</p>
    <p>Long John Silver stepped forward with a broad smile. "Welcome aboard the Hispaniola, young Jim Hawkins," said Long John Silver.</p>
    <p>Silver shook hands with Dr. Livesey and assured Squire Trelawney that John Silver knew every reef in the southern seas. Jim listened intently as Silver spoke.</p>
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

async function openEpubBuffer(page: Page, buffer: Buffer, name: string): Promise<void> {
  await page.goto('/');
  await page.locator('#epub-file-input').setInputFiles({
    name,
    mimeType: 'application/epub+zip',
    buffer,
  });
  await expect(page.locator('#reader-view')).toBeVisible();
  await expect
    .poll(async () => page.frames().filter((frame) => frame !== page.mainFrame()).length)
    .toBeGreaterThan(0);
}

function getContentFrame(page: Page, expectedText?: string): Frame {
  const frames = page.frames().filter((frame) => frame !== page.mainFrame());
  if (frames.length === 0) {
    throw new Error('Expected at least one content iframe');
  }
  return expectedText ? (frames[0]!) : frames[0]!;
}

async function countAnalysisCacheEntriesInIdb(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('katha-library');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      const tx = db.transaction('analysisCache', 'readonly');
      return await new Promise<number>((resolve, reject) => {
        const req = tx.objectStore('analysisCache').count();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  });
}

test.describe("Docked Who's who panel (no-spoiler, offline, accessible)", () => {
  test('lists characters strictly up to reading position, removes later characters when moving back, and navigates via appearance links', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, createTreasureIslandEpub(), 'treasure-island.epub');
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');

    const whosWhoToggle = page.locator('#whos-who-toggle');
    const whosWhoPanel = page.locator('#whos-who-panel');
    const whosWhoList = page.locator('#whos-who-list');

    await expect(whosWhoToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(whosWhoPanel).toBeHidden();

    // Open Who's who on Chapter 1
    await whosWhoToggle.click();
    await expect(whosWhoPanel).toBeVisible();
    await expect(whosWhoToggle).toHaveAttribute('aria-expanded', 'true');

    // Chapter 1 characters appear; Chapter 2 characters MUST NOT appear (no-spoiler rule)
    await expect(whosWhoList).toBeVisible();
    await expect(whosWhoList).toContainText('Jim Hawkins');
    await expect(whosWhoList).toContainText('Billy Bones');
    await expect(whosWhoList).toContainText('Livesey');
    await expect(whosWhoList).not.toContainText('Silver');
    await expect(whosWhoList).not.toContainText('Trelawney');

    // Verify aliases ("Other names") and first/last appearance links are rendered
    const bonesItem = whosWhoList.locator('li.whos-who-item', {
      has: page.locator('h3', { hasText: 'Billy Bones' }),
    });
    await expect(bonesItem).toContainText('Other names:');
    await expect(bonesItem).toContainText('Captain Bones');
    await expect(bonesItem.locator('a[data-appearance="first"]')).toContainText(
      'Chapter 1: At the Benbow Inn',
    );
    await expect(bonesItem.locator('a[data-appearance="last"]')).toContainText(
      'Chapter 1: At the Benbow Inn',
    );

    // Advance to Chapter 2
    await page.locator('#next-section').click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');

    // Chapter 2 characters now appear, and Jim Hawkins's last appearance updates to Chapter 2
    await expect(whosWhoList).toContainText('Silver');
    await expect(whosWhoList).toContainText('Trelawney');
    const jimItemCh2 = whosWhoList.locator('li.whos-who-item', {
      has: page.locator('h3', { hasText: 'Jim Hawkins' }),
    });
    await expect(jimItemCh2.locator('a[data-appearance="first"]')).toContainText(
      'Chapter 1: At the Benbow Inn',
    );
    await expect(jimItemCh2.locator('a[data-appearance="last"]')).toContainText(
      'Chapter 2: At the Bristol Docks',
    );

    // Click Jim Hawkins's First appearance link -> navigates back to Chapter 1
    await jimItemCh2.locator('a[data-appearance="first"]').click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    await expect(page.locator('#status-region')).toContainText(
      'Moved to first appearance of Jim Hawkins in Chapter 1: At the Benbow Inn',
    );

    // Moving back to Chapter 1 MUST hide Chapter 2 characters (no-spoiler rule on moving back)
    await expect(whosWhoList).toContainText('Jim Hawkins');
    await expect(whosWhoList).not.toContainText('Silver');
    await expect(whosWhoList).not.toContainText('Trelawney');

    // Verify IndexedDB cached the analysis results and cascade-deletes them when the book is removed
    await expect.poll(() => countAnalysisCacheEntriesInIdb(page)).toBeGreaterThan(0);

    await page.locator('#back-to-library').click();
    await expect(page.locator('#library-view')).toBeVisible();
    await page.locator('.book-item button', { hasText: 'Remove' }).first().click();
    await expect.poll(() => countAnalysisCacheEntriesInIdb(page)).toBe(0);

    expect(pageErrors).toEqual([]);
  });

  test('refreshes Who\'s who on heading selection, next/previous heading, page-list button, and go-to-page jump without spoilers', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

    const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:77777777-9999-4aaa-8bbb-cccccccccccc</dc:identifier>
    <dc:title>Treasure Island Semantics</dc:title>
    <dc:creator>Robert Louis Stevenson</dc:creator>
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
        <li><a href="chapter1.xhtml">Chapter 1: At the Benbow Inn</a></li>
        <li><a href="chapter2.xhtml">Chapter 2: At the Bristol Docks</a></li>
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
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head>
    <title>Chapter 1: At the Benbow Inn</title>
    <style>
      .col-break { break-before: column; -webkit-column-break-before: always; }
    </style>
  </head>
  <body>
    <span epub:type="pagebreak" id="p1" title="1"></span>
    <h1 id="h-benbow">Chapter 1: At the Benbow Inn</h1>
    <p>Jim Hawkins kept watch by the hearth of the Benbow Inn when Billy Bones arrived with his heavy sea-chest.</p>
    <p>"Bring me a glass of rum, lad," said Billy Bones, and Jim hurried to obey. Captain Bones paced the parlor floor.</p>
    <p>That evening Dr. Livesey rode up from the village. Doctor Livesey warned Billy Bones to keep his temper in check.</p>
    <section class="col-break">
      <span epub:type="pagebreak" id="p2" title="2"></span>
      <h2 id="h-spyglass">The Spyglass Rumor</h2>
      <p>On the misty road outside the inn, Captain Smollett strode briskly toward the lantern light and greeted Jim Hawkins.</p>
      <p>"Keep a sharp lookout, lad," said Captain Smollett, inspecting the harbor chart. Alexander Smollett warned Billy Bones that rough weather was coming.</p>
      <p>Smollett spoke quietly with Dr. Livesey before returning to the road. Captain Smollett left his compass on the table.</p>
    </section>
  </body>
</html>`;

    const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Chapter 2: At the Bristol Docks</title></head>
  <body>
    <span epub:type="pagebreak" id="p3" title="3"></span>
    <h1 id="h-bristol">Chapter 2: At the Bristol Docks</h1>
    <p>Weeks later, Squire Trelawney greeted Jim Hawkins and Dr. Livesey along the busy quays of Bristol.</p>
    <p>"I have hired the finest ship and cook in England," declared Squire Trelawney. Trelawney pointed toward a cheerful man on a crutch.</p>
    <p>Long John Silver stepped forward with a broad smile. "Welcome aboard the Hispaniola, young Jim Hawkins," said Long John Silver.</p>
    <p>Silver shook hands with Dr. Livesey and assured Squire Trelawney that John Silver knew every reef in the southern seas.</p>
  </body>
</html>`;

    const epubBuffer = buildZipBuffer([
      { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
      { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/chapter2.xhtml', data: ch2, method: ZIP_METHOD_DEFLATE },
    ]);

    const whosWhoList = page.locator('#whos-who-list');

    await page.setViewportSize({ width: 900, height: 720 });
    await openEpubBuffer(page, epubBuffer, 'treasure-island-semantics.epub');
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');

    // Switch to paginated mode so intra-chapter page breaks isolate Page 1 from Page 2
    await selectReadingLayout(page, 'paginated');
    await expect(page.locator('#status-region')).toContainText('Switched to paginated mode.');

    // Open Who's who panel on Chapter 1, Page 1
    await toggleWhosWho(page);
    await expect(whosWhoList).toBeVisible();
    await expect(whosWhoList).toContainText('Jim Hawkins');
    await expect(whosWhoList).toContainText('Billy Bones');
    await expect(whosWhoList).not.toContainText('Smollett');
    await expect(whosWhoList).not.toContainText('Silver');
    await expect(whosWhoList).not.toContainText('Trelawney');

    // 1. Select a heading (Headings tab): forward to Page 2 heading, then backward to Page 1 heading
    await page.getByRole('button', { name: 'Table of contents' }).click();
    await page.getByRole('tab', { name: 'Headings' }).click();
    await page.getByRole('button', { name: /Heading level 2: The Spyglass Rumor/i }).click();
    await expect(page.locator('#status-region')).toContainText('Moved to heading level 2: "The Spyglass Rumor"');
    await toggleWhosWho(page);
    await expect(whosWhoList).toContainText('Smollett');
    await expect(whosWhoList).not.toContainText('Silver');

    await page.getByRole('button', { name: 'Table of contents' }).click();
    await page.getByRole('tab', { name: 'Headings' }).click();
    await page.getByRole('button', { name: /Heading level 1: Chapter 1: At the Benbow Inn/i }).click();
    await expect(page.locator('#status-region')).toContainText(
      'Moved to heading level 1: "Chapter 1: At the Benbow Inn"',
    );
    await toggleWhosWho(page);
    await expect(whosWhoList).toContainText('Jim Hawkins');
    await expect(whosWhoList).not.toContainText('Smollett');
    await expect(whosWhoList).not.toContainText('Silver');

    // 2. Next / previous heading (Alt+] / Alt+[) with Who's who panel open live
    await page.keyboard.press('Alt+BracketRight');
    await expect(page.locator('#status-region')).toContainText('Moved to heading level 2: "The Spyglass Rumor"');
    await expect(whosWhoList).toBeVisible();
    await expect(whosWhoList).toContainText('Smollett');

    await page.keyboard.press('Alt+BracketRight');
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    await expect(page.locator('#status-region')).toContainText(
      'Moved to heading level 1: "Chapter 2: At the Bristol Docks"',
    );
    await expect(whosWhoList).toContainText('Silver');
    await expect(whosWhoList).toContainText('Trelawney');

    await page.keyboard.press('Alt+BracketLeft');
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    await expect(page.locator('#status-region')).toContainText('Moved to heading level 2: "The Spyglass Rumor"');
    await expect(whosWhoList).toContainText('Smollett');
    await expect(whosWhoList).not.toContainText('Silver');
    await expect(whosWhoList).not.toContainText('Trelawney');

    // 3. Go to page N (Alt+G / Go to print page form): jump forward to page 3, then back to page 1
    await page.keyboard.press('Alt+KeyG');
    const pageInput = page.getByLabel('Go to print page');
    await expect(pageInput).toBeFocused();
    await pageInput.fill('3');
    await page.keyboard.press('Enter');
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    await toggleWhosWho(page);
    await expect(whosWhoList).toContainText('Silver');
    await expect(whosWhoList).toContainText('Trelawney');

    await page.keyboard.press('Alt+KeyG');
    await expect(pageInput).toBeFocused();
    await pageInput.fill('1');
    await page.keyboard.press('Enter');
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    await toggleWhosWho(page);
    await expect(whosWhoList).toContainText('Jim Hawkins');
    await expect(whosWhoList).not.toContainText('Smollett');
    await expect(whosWhoList).not.toContainText('Silver');
    await expect(whosWhoList).not.toContainText('Trelawney');

    // 4. Go to a page-list page (Pages tab buttons): click Page 3, then click Page 1
    await page.getByRole('button', { name: 'Table of contents' }).click();
    await page.getByRole('tab', { name: 'Pages' }).click();
    await page.getByRole('button', { name: 'Page 3' }).click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    await toggleWhosWho(page);
    await expect(whosWhoList).toContainText('Silver');
    await expect(whosWhoList).toContainText('Trelawney');

    await page.getByRole('button', { name: 'Table of contents' }).click();
    await page.getByRole('tab', { name: 'Pages' }).click();
    await page.getByRole('button', { name: 'Page 1' }).click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    await toggleWhosWho(page);
    await expect(whosWhoList).toContainText('Jim Hawkins');
    await expect(whosWhoList).not.toContainText('Smollett');
    await expect(whosWhoList).not.toContainText('Silver');
    await expect(whosWhoList).not.toContainText('Trelawney');

    expect(pageErrors).toEqual([]);
  });

  test('opens a character in the panel when selecting their name via pointer or keyboard', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, createTreasureIslandEpub(), 'treasure-island-select.epub');

    const whosWhoPanel = page.locator('#whos-who-panel');
    await expect(whosWhoPanel).toBeHidden();

    // 1. Pointer selection (double-click) of "Hawkins" in Chapter 1 text
    const frame = getContentFrame(page);
    const hawkinsPoint = await frame.evaluate(() => {
      const paragraphs = Array.from(document.querySelectorAll('p'));
      for (const p of paragraphs) {
        const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
        let node: Node | null;
        while ((node = walker.nextNode())) {
          const idx = (node.textContent ?? '').indexOf('Hawkins');
          if (idx >= 0) {
            const range = document.createRange();
            range.setStart(node, idx);
            range.setEnd(node, idx + 'Hawkins'.length);
            const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
            return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
          }
        }
      }
      return null;
    });
    expect(hawkinsPoint).not.toBeNull();

    const frameBox = await frame.frameElement().then((el) => el.boundingBox());
    expect(frameBox).not.toBeNull();

    await page.mouse.dblclick(frameBox!.x + hawkinsPoint!.x, frameBox!.y + hawkinsPoint!.y);

    await expect(whosWhoPanel).toBeVisible();
    const activeRow = page.locator('#whos-who-list li.is-active');
    await expect(activeRow).toContainText('Jim Hawkins');
    await expect(activeRow).toHaveAttribute('aria-current', 'true');

    // Escape closes the panel and restores focus to #whos-who-toggle
    await page.keyboard.press('Escape');
    await expect(whosWhoPanel).toBeHidden();
    await expect(page.locator('#whos-who-toggle')).toBeFocused();

    // 2. Keyboard selection of "Billy Bones" in Chapter 1 text
    await frame.evaluate(() => {
      const paragraphs = Array.from(document.querySelectorAll('p'));
      for (const p of paragraphs) {
        const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
        let node: Node | null;
        while ((node = walker.nextNode())) {
          const idx = (node.textContent ?? '').indexOf('Billy Bones');
          if (idx >= 0) {
            const range = document.createRange();
            range.setStart(node, idx);
            range.setEnd(node, idx + 'Billy Bones'.length);
            const sel = window.getSelection();
            sel?.removeAllRanges();
            sel?.addRange(range);
            document.dispatchEvent(new Event('selectionchange'));
            document.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', shiftKey: true, bubbles: true }));
            return;
          }
        }
      }
    });

    await expect(whosWhoPanel).toBeVisible();
    const bonesRow = page.locator('#whos-who-list li.is-active');
    await expect(bonesRow).toContainText('Billy Bones');
    await expect(bonesRow.locator('h3')).toBeFocused();

    expect(pageErrors).toEqual([]);
  });

  test('opens Who’s who on single click or keyboard Enter/Space on inline character name buttons, shows offline rules summary, and restores focus on Escape', async ({
    page,
  }, testInfo) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, createTreasureIslandEpub(), 'treasure-island-buttons.epub');

    const whosWhoPanel = page.locator('#whos-who-panel');
    await expect(whosWhoPanel).toBeHidden();

    const frame = getContentFrame(page);
    const jimButtons = frame.locator('[data-katha-character-name="true"]', {
      hasText: 'Jim Hawkins',
    });
    const bonesButtons = frame.locator('[data-katha-character-name="true"]', {
      hasText: 'Billy Bones',
    });

    // Background offline analysis annotates discovered Chapter 1 characters without opening the panel
    await expect(jimButtons.first()).toBeVisible({ timeout: 10_000 });
    await expect(bonesButtons.first()).toBeVisible();

    // Headings must not contain annotated character name buttons
    await expect(frame.locator('h1 [data-katha-character-name="true"]')).toHaveCount(0);

    // 1. Single click on "Jim Hawkins" opens Who's who focused on Jim Hawkins with offline summary
    await jimButtons.first().click();

    await expect(whosWhoPanel).toBeVisible();
    const activeRow = page.locator('#whos-who-list li.is-active');
    await expect(activeRow).toContainText('Jim Hawkins');
    await expect(activeRow.locator('h3')).toBeFocused();
    await expect(page.locator('#status-region')).toContainText("Opened Who's who for Jim Hawkins");

    // Offline summary is rendered with data-description-source="rules" and zero AI badge
    const descBlock = activeRow.locator('.whos-who-description-block');
    await expect(descBlock).toBeVisible();
    const descText = descBlock.locator('.whos-who-description');
    await expect(descText).toHaveAttribute('data-description-source', 'rules');
    await expect(descText).toContainText('Mentioned');
    await expect(descBlock.locator('.ai-badge')).toHaveCount(0);
    // Strict no-spoiler check: unread Chapter 2 characters never appear in Chapter 1 summaries
    await expect(descText).not.toContainText('Silver');
    await expect(descText).not.toContainText('Trelawney');

    // Escape closes the panel and restores focus to the originating character name button
    await page.keyboard.press('Escape');
    await expect(whosWhoPanel).toBeHidden();
    await expect(jimButtons.first()).toBeFocused();

    // 2. Keyboard Enter on "Billy Bones" button opens panel to Billy Bones, Escape returns focus
    await bonesButtons.first().focus();
    await expect(bonesButtons.first()).toBeFocused();
    await page.keyboard.press('Enter');

    await expect(whosWhoPanel).toBeVisible();
    const bonesRow = page.locator('#whos-who-list li.is-active');
    await expect(bonesRow).toContainText('Billy Bones');
    await expect(bonesRow.locator('h3')).toBeFocused();
    await expect(bonesRow.locator('.whos-who-description')).toHaveAttribute(
      'data-description-source',
      'rules',
    );

    await page.keyboard.press('Escape');
    await expect(whosWhoPanel).toBeHidden();
    await expect(bonesButtons.first()).toBeFocused();

    // 3. Keyboard Space on "Jim Hawkins" button also activates it without scrolling past
    await jimButtons.first().focus();
    await expect(jimButtons.first()).toBeFocused();
    await page.keyboard.press('Space');

    await expect(whosWhoPanel).toBeVisible();
    await expect(page.locator('#whos-who-list li.is-active')).toContainText('Jim Hawkins');
    await expect(page.locator('#whos-who-list li.is-active h3')).toBeFocused();

    // 4. Verify axe-core passes with zero violations across all four themes
    const themes = ['light', 'sepia', 'dark', 'high-contrast'] as const;
    for (const theme of themes) {
      await page.evaluate((t) => {
        document.documentElement.dataset.theme = t;
      }, theme);
      await checkAccessibility(page, testInfo, {
        name: `whos-who inline character buttons ${theme}`,
        viewport: { width: 1280, height: 720 },
        colorScheme: theme === 'dark' || theme === 'high-contrast' ? 'dark' : 'light',
        forcedColors: 'none',
        reducedMotion: 'no-preference',
      });
    }

    expect(pageErrors).toEqual([]);
  });

  test('inline character buttons expose aria-haspopup, accessible description, and aria-expanded in chapter ARIA snapshot', async ({
    page,
  }, testInfo) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, createTreasureIslandEpub(), 'treasure-island-aria.epub');

    const whosWhoPanel = page.locator('#whos-who-panel');
    await expect(whosWhoPanel).toBeHidden();

    const frame = getContentFrame(page);
    const jimButtons = frame.locator('[data-katha-character-name="true"]', {
      hasText: 'Jim Hawkins',
    });
    const bonesButtons = frame.locator('[data-katha-character-name="true"]', {
      hasText: 'Billy Bones',
    });

    await expect(jimButtons.first()).toBeVisible({ timeout: 10_000 });
    await expect(bonesButtons.first()).toBeVisible();

    // Default closed state: popup semantics, contextual description, aria-expanded="false"
    await expect(jimButtons.first()).toHaveAttribute('aria-haspopup', 'dialog');
    await expect(jimButtons.first()).toHaveAttribute('aria-expanded', 'false');
    await expect(jimButtons.first()).toHaveAccessibleDescription("Open Who's who card");
    await expect(bonesButtons.first()).toHaveAttribute('aria-haspopup', 'dialog');
    await expect(bonesButtons.first()).toHaveAttribute('aria-expanded', 'false');
    await expect(bonesButtons.first()).toHaveAccessibleDescription("Open Who's who card");

    const closedSnapshot = await frame.locator('body').ariaSnapshot();
    expect(closedSnapshot).toContain('button "Jim Hawkins"');
    expect(closedSnapshot).not.toContain('button "Jim Hawkins" [expanded]');
    expect(closedSnapshot).not.toContain('button "Billy Bones" [expanded]');

    // Open Who's who for Jim Hawkins: all Jim Hawkins instances become expanded, Billy Bones stays collapsed
    await jimButtons.first().click();
    await expect(whosWhoPanel).toBeVisible();
    const jimCount = await jimButtons.count();
    for (let i = 0; i < jimCount; i += 1) {
      await expect(jimButtons.nth(i)).toHaveAttribute('aria-expanded', 'true');
    }
    await expect(bonesButtons.first()).toHaveAttribute('aria-expanded', 'false');

    const jimOpenSnapshot = await frame.locator('body').ariaSnapshot();
    expect(jimOpenSnapshot).toContain('button "Jim Hawkins" [expanded]');
    expect(jimOpenSnapshot).not.toContain('button "Billy Bones" [expanded]');

    // Switching to Billy Bones updates expanded state to Billy Bones and collapses Jim Hawkins
    await bonesButtons.first().click();
    await expect(page.locator('#whos-who-list li.is-active')).toContainText('Billy Bones');
    await expect(bonesButtons.first()).toHaveAttribute('aria-expanded', 'true');
    for (let i = 0; i < jimCount; i += 1) {
      await expect(jimButtons.nth(i)).toHaveAttribute('aria-expanded', 'false');
    }

    const bonesOpenSnapshot = await frame.locator('body').ariaSnapshot();
    expect(bonesOpenSnapshot).toContain('button "Billy Bones" [expanded]');
    expect(bonesOpenSnapshot).not.toContain('button "Jim Hawkins" [expanded]');

    await checkAccessibility(page, testInfo, {
      name: 'whos-who inline character buttons aria expanded',
      viewport: { width: 1280, height: 720 },
      colorScheme: 'light',
      forcedColors: 'none',
      reducedMotion: 'no-preference',
    });

    // Closing Who's who resets all inline character buttons back to aria-expanded="false"
    await page.keyboard.press('Escape');
    await expect(whosWhoPanel).toBeHidden();
    await expect(bonesButtons.first()).toHaveAttribute('aria-expanded', 'false');
    for (let i = 0; i < jimCount; i += 1) {
      await expect(jimButtons.nth(i)).toHaveAttribute('aria-expanded', 'false');
    }

    const afterCloseSnapshot = await frame.locator('body').ariaSnapshot();
    expect(afterCloseSnapshot).not.toContain('[expanded]');

    expect(pageErrors).toEqual([]);
  });

  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1280, height: 900 },
  ]) {
    test(`keeps multi-word character names inline so they wrap like text at ${viewport.width}x${viewport.height}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await openEpubBuffer(page, createTreasureIslandEpub(), `treasure-island-wrap-${viewport.width}.epub`);

      const frame = getContentFrame(page);
      const jim = frame.locator('[data-katha-character-name="true"]', { hasText: 'Jim Hawkins' }).first();
      await expect(jim).toBeVisible({ timeout: 10_000 });

      // Narrow the paragraph so "Jim Hawkins" must break across two lines. A name that
      // flows like text yields one client rect per line, each no taller than a line box;
      // an atomic inline-block (what a <button> is) yields one rect two lines tall and
      // pushes the rest of the paragraph apart.
      const layout = await jim.evaluate((el) => {
        const paragraph = el.closest('p') ?? el.parentElement!;
        const previousWidth = (paragraph as HTMLElement).style.width;
        (paragraph as HTMLElement).style.width = '1ch';
        const view = el.ownerDocument.defaultView!;
        const style = view.getComputedStyle(paragraph);
        const fontSize = parseFloat(style.fontSize);
        const lineHeight = style.lineHeight === 'normal' ? fontSize * 1.2 : parseFloat(style.lineHeight);
        const rects = Array.from(el.getClientRects()).map((r) => ({ height: r.height, top: r.top }));
        (paragraph as HTMLElement).style.width = previousWidth;
        return { rects, lineHeight };
      });

      expect(layout.rects.length).toBeGreaterThanOrEqual(2);
      for (const rect of layout.rects) {
        expect(rect.height).toBeLessThanOrEqual(layout.lineHeight + 1);
      }
      expect(new Set(layout.rects.map((r) => Math.round(r.top))).size).toBe(layout.rects.length);

      // Still exposed as a named, focusable button
      await expect(frame.getByRole('button', { name: 'Jim Hawkins' }).first()).toBeVisible();
      await expect(jim).toHaveAttribute('tabindex', '0');
    });
  }

  test('preserves >= 3:1 focus outline contrast on character names inside active read-aloud highlights', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.addInitScript(() => {
      let activeUtterance: {
        text: string;
        onboundary: ((ev: Event) => void) | null;
      } | null = null;
      class StubSpeechSynthesisUtterance {
        text: string;
        lang = '';
        rate = 1;
        voice = null;
        onend = null;
        onerror = null;
        onboundary: ((ev: Event) => void) | null = null;
        constructor(text = '') {
          this.text = text;
        }
      }
      Object.defineProperty(window, 'SpeechSynthesisUtterance', {
        configurable: true,
        writable: true,
        value: StubSpeechSynthesisUtterance,
      });
      Object.defineProperty(window, 'speechSynthesis', {
        configurable: true,
        writable: true,
        value: {
          speak(utterance: StubSpeechSynthesisUtterance) {
            activeUtterance = utterance;
          },
          pause() {},
          resume() {},
          cancel() {
            activeUtterance = null;
          },
          getVoices() {
            return [{ voiceURI: 'voice-en-us', name: 'English US', lang: 'en-US', localService: true, default: true }];
          },
          addEventListener() {},
          removeEventListener() {},
        },
      });
      (window as unknown as Record<string, unknown>).__kathaSpeechStub = {
        triggerBoundary(charIndex: number, charLength: number) {
          if (!activeUtterance) return false;
          const ev = new Event('boundary') as Event & {
            charIndex: number;
            charLength: number;
            name: string;
          };
          ev.charIndex = charIndex;
          ev.charLength = charLength;
          ev.name = 'word';
          activeUtterance.onboundary?.(ev);
          return true;
        },
      };
    });

    const parseRgb = (cssColor: string): [number, number, number] => {
      const match = cssColor.match(/rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/);
      if (!match) {
        throw new Error(`Unexpected RGB color string: ${cssColor}`);
      }
      return [Number(match[1]), Number(match[2]), Number(match[3])];
    };

    const relativeLuminance = ([r, g, b]: [number, number, number]): number => {
      const toLinear = (c: number): number => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
    };

    const contrastRatio = (c1: [number, number, number], c2: [number, number, number]): number => {
      const l1 = relativeLuminance(c1);
      const l2 = relativeLuminance(c2);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, createTreasureIslandEpub(), 'treasure-island-read-aloud-focus.epub');

    // Switch to High Contrast theme
    await openReadingSettings(page);
    await page.locator('#typography-theme').selectOption('high-contrast');
    await closeReadingSettings(page);

    const frame = getContentFrame(page);
    const jimButton = frame.locator('[data-katha-character-name="true"]', { hasText: 'Jim Hawkins' }).first();
    await expect(jimButton).toBeVisible({ timeout: 10_000 });

    // Start Read Aloud and advance to the sentence containing "Jim Hawkins" if needed
    await page.locator('#read-aloud-toggle').click();
    await expect(page.locator('#read-aloud-toggle')).toHaveAttribute('aria-pressed', 'true');
    const highlightedJim = frame.locator('[data-katha-character-name="true"]:has([data-katha-read-aloud="true"])', {
      hasText: 'Jim Hawkins',
    }).first();
    for (let step = 0; step < 3; step += 1) {
      if ((await highlightedJim.count()) > 0) {
        break;
      }
      await page.locator('#read-aloud-next').click();
      await page.waitForTimeout(100);
    }
    await expect(highlightedJim).toBeVisible();

    // Establish keyboard focus modality so :focus-visible matches when focusing the character button
    await page.keyboard.press('Tab');
    await highlightedJim.focus();
    const ttsFocusStyle = await highlightedJim.evaluate((el) => {
      const cs = el.ownerDocument.defaultView!.getComputedStyle(el);
      return {
        focusVisible: el.matches(':focus-visible'),
        outlineColor: cs.outlineColor,
        outlineWidth: cs.outlineWidth,
        boxShadow: cs.boxShadow,
      };
    });
    expect(ttsFocusStyle.focusVisible).toBe(true);
    expect(ttsFocusStyle.outlineWidth).toBe('2px');
    expect(ttsFocusStyle.outlineColor).toBe('rgb(0, 0, 0)');
    expect(contrastRatio(parseRgb(ttsFocusStyle.outlineColor), [255, 234, 0])).toBeGreaterThanOrEqual(3);
    expect(ttsFocusStyle.boxShadow).toContain('rgb(255, 255, 255)');

    // Trigger word highlight on "Jim" and verify >= 3:1 focus outline contrast in High Contrast and Dark themes
    const triggered = await page.evaluate(() => {
      const stub = (window as unknown as { __kathaSpeechStub?: { triggerBoundary: (i: number, l: number) => boolean } })
        .__kathaSpeechStub;
      return stub?.triggerBoundary(0, 3) ?? false;
    });
    expect(triggered).toBe(true);
    await expect(highlightedJim.locator('span[data-katha-read-aloud-word="true"]')).toHaveCount(1);

    await page.keyboard.press('Tab');
    await highlightedJim.focus();
    const hcWordOutline = await highlightedJim.evaluate(
      (el) => el.ownerDocument.defaultView!.getComputedStyle(el).outlineColor,
    );
    expect(hcWordOutline).toBe('rgb(0, 0, 0)');
    expect(contrastRatio(parseRgb(hcWordOutline), [255, 255, 255])).toBeGreaterThanOrEqual(3);

    await openReadingSettings(page);
    await page.locator('#typography-theme').selectOption('dark');
    await closeReadingSettings(page);
    await page.keyboard.press('Tab');
    await highlightedJim.focus();
    const darkWordStyle = await highlightedJim.evaluate((el) => {
      const cs = el.ownerDocument.defaultView!.getComputedStyle(el);
      return { outlineColor: cs.outlineColor, boxShadow: cs.boxShadow };
    });
    expect(darkWordStyle.outlineColor).toBe('rgb(0, 0, 0)');
    expect(contrastRatio(parseRgb(darkWordStyle.outlineColor), [251, 191, 36])).toBeGreaterThanOrEqual(3);
    expect(darkWordStyle.boxShadow).toContain('rgb(255, 255, 255)');

    // Stop TTS and verify ancestor-wrapped Media Overlay highlight (.-epub-media-overlay-active) in High Contrast
    await page.locator('#read-aloud-stop').click();
    await expect(page.locator('#read-aloud-toggle')).toHaveAttribute('aria-pressed', 'false');
    await openReadingSettings(page);
    await page.locator('#typography-theme').selectOption('high-contrast');
    await closeReadingSettings(page);

    await jimButton.evaluate((el) => {
      el.closest('p')?.classList.add('-epub-media-overlay-active');
    });
    await page.keyboard.press('Tab');
    await jimButton.focus();
    const moFocusStyle = await jimButton.evaluate((el) => {
      const cs = el.ownerDocument.defaultView!.getComputedStyle(el);
      return {
        focusVisible: el.matches(':focus-visible'),
        outlineColor: cs.outlineColor,
        boxShadow: cs.boxShadow,
      };
    });
    expect(moFocusStyle.focusVisible).toBe(true);
    expect(moFocusStyle.outlineColor).toBe('rgb(0, 0, 0)');
    expect(contrastRatio(parseRgb(moFocusStyle.outlineColor), [255, 234, 0])).toBeGreaterThanOrEqual(3);
    expect(moFocusStyle.boxShadow).toContain('rgb(255, 255, 255)');

    expect(pageErrors).toEqual([]);
  });

  test('derives explicit, talks-to, and appears-with character relations without spoilers, links to passages, and passes axe scans', async ({
    page,
  }, testInfo) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

    const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:77777777-aaaa-4bbb-8ccc-dddddddddddd</dc:identifier>
    <dc:title>Treasure Island Relations</dc:title>
    <dc:creator>Robert Louis Stevenson</dc:creator>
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
        <li><a href="chapter1.xhtml">Chapter 1: At the Benbow Inn</a></li>
        <li><a href="chapter2.xhtml">Chapter 2: At the Bristol Docks</a></li>
      </ol>
    </nav>
  </body>
</html>`;

    const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1: At the Benbow Inn</title></head>
  <body>
    <h1>Chapter 1: At the Benbow Inn</h1>
    <p>Jim Hawkins and Mrs. Sarah Hawkins prepared the Benbow Inn for evening guests.</p>
    <p>Jim Hawkins helped his mother, Mrs. Sarah Hawkins, tend the hearth of the Benbow Inn.</p>
    <p>Mrs. Sarah Hawkins watched Billy Bones haul his sea-chest indoors while Jim Hawkins bolted the door.</p>
    <p>"Bring me a glass of rum, Jim Hawkins," said Billy Bones.</p>
    <p>"Right away, Billy Bones," replied Jim Hawkins.</p>
    <p>Dr. Livesey rode in from the village and stood quietly beside Mrs. Sarah Hawkins.</p>
    <p>Dr. Livesey warned Billy Bones to keep his temper.</p>
  </body>
</html>`;

    const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2: At the Bristol Docks</title></head>
  <body>
    <h1>Chapter 2: At the Bristol Docks</h1>
    <p>Weeks later, Squire Trelawney waited along the Bristol quays.</p>
    <p>Weeks later, Dr. Livesey greeted his friend, Squire Trelawney, at the Bristol quays.</p>
    <p>Squire Trelawney introduced Long John Silver to Jim Hawkins and Dr. Livesey.</p>
    <p>"Welcome aboard the Hispaniola, Jim Hawkins," said Long John Silver.</p>
    <p>"Thank you, Long John Silver," answered Jim Hawkins.</p>
  </body>
</html>`;

    const epubBuffer = buildZipBuffer([
      { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
      { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/chapter2.xhtml', data: ch2, method: ZIP_METHOD_DEFLATE },
    ]);

    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, epubBuffer, 'treasure-island-relations.epub');
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');

    await page.locator('#whos-who-toggle').click();
    const whosWhoPanel = page.locator('#whos-who-panel');
    const whosWhoList = page.locator('#whos-who-list');
    await expect(whosWhoPanel).toBeVisible();

    const jimCardCh1 = whosWhoList.locator('li.whos-who-item', {
      has: page.locator('h3', { hasText: 'Jim Hawkins' }),
    });
    await expect(jimCardCh1).toBeVisible();

    // Screen-reader semantic structure: h4 heading + ul[aria-labelledby] + passage links
    const relListCh1 = jimCardCh1.locator('ul.whos-who-relations-list');
    await expect(relListCh1).toBeVisible();
    await expect(jimCardCh1.locator('h4.whos-who-relations-heading')).toHaveText('Relations so far');

    // Explicit kinship relation ("Mother of" / "Son of") and dialogue pair ("Talks with") appear in Ch1
    await expect(relListCh1).toContainText('Son of Mrs. Sarah Hawkins');
    await expect(relListCh1).toContainText('Talks with Billy Bones');

    // No-spoiler: Chapter 2 relations MUST NOT appear while on Chapter 1
    await expect(whosWhoList).not.toContainText('Squire Trelawney');
    await expect(whosWhoList).not.toContainText('Long John Silver');

    // Advance to Chapter 2: new explicit ("Friend of") and dialogue relations appear
    await page.locator('#next-section').click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');

    const liveseyCardCh2 = whosWhoList.locator('li.whos-who-item', {
      has: page.locator('h3', { hasText: 'Dr. Livesey' }),
    });
    await expect(liveseyCardCh2.locator('ul.whos-who-relations-list')).toContainText(
      'Friend of Squire Trelawney',
    );

    const jimCardCh2 = whosWhoList.locator('li.whos-who-item', {
      has: page.locator('h3', { hasText: 'Jim Hawkins' }),
    });
    const jimCh1RelationLink = jimCardCh2.locator(
      'a.whos-who-relation-link[data-relation-kind="explicit"]',
    ).first();
    await expect(jimCh1RelationLink).toContainText('Chapter 1: At the Benbow Inn');
    await expect(jimCh1RelationLink).toHaveAttribute('aria-label', /Chapter 1: At the Benbow Inn.*Jim Hawkins/);

    // Axe accessibility scan with relations visible in Chapter 2
    await page.mouse.click(0, 0);
    await checkAccessibility(page, testInfo, {
      name: 'whos-who relations light',
      viewport: { width: 1280, height: 720 },
      colorScheme: 'light',
      forcedColors: 'none',
      reducedMotion: 'no-preference',
    });

    // Click Jim's Chapter 1 relation link -> navigates back to Chapter 1 and hides Chapter 2 relations
    await jimCh1RelationLink.click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    await expect(page.locator('#status-region')).toContainText(
      'Moved to passage for Jim Hawkins',
    );
    await expect(whosWhoList).not.toContainText('Squire Trelawney');
    await expect(whosWhoList).not.toContainText('Long John Silver');

    expect(pageErrors).toEqual([]);
  });

  for (const mode of A11Y_MODES) {
    test(`passes accessibility checks with Who's who panel open in ${mode.name}`, async ({ page }, testInfo) => {
      await page.setViewportSize(mode.viewport);
      await page.emulateMedia({
        colorScheme: mode.colorScheme,
        forcedColors: mode.forcedColors,
        reducedMotion: mode.reducedMotion,
      });

      await openEpubBuffer(page, createTreasureIslandEpub(), `treasure-island-a11y-${mode.name}.epub`);
      await page.locator('#next-section').click();
      await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
      await toggleWhosWho(page);
      await expect(page.locator('#whos-who-panel')).toBeVisible();
      await expect(page.locator('#whos-who-list li')).not.toHaveCount(0);

      if (!(await page.locator('#reader-bottom-sheet').isVisible())) {
        await page.mouse.click(0, 0);
      }
      await checkAccessibility(page, testInfo, mode);
    });
  }

  for (const theme of ['light', 'sepia', 'dark', 'high-contrast'] as const) {
    test(`passes axe-core checks with Who's who panel open in ${theme} theme`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width: 1280, height: 720 });
      await openEpubBuffer(page, createTreasureIslandEpub(), `treasure-island-theme-${theme}.epub`);

      await openReadingSettings(page);
      await page.locator('#typography-theme').selectOption(theme);

      await page.locator('#whos-who-toggle').click();
      await expect(page.locator('#whos-who-panel')).toBeVisible();
      await expect(page.locator('#whos-who-list li')).not.toHaveCount(0);

      await page.mouse.click(0, 0);
      await checkAccessibility(page, testInfo, {
        name: `whos-who ${theme} theme`,
        viewport: { width: 1280, height: 720 },
        colorScheme: theme === 'dark' || theme === 'high-contrast' ? 'dark' : 'light',
        forcedColors: 'none',
        reducedMotion: 'no-preference',
      });

      // Switch to Map view and scan with axe-core in the same theme
      await page.locator('#whos-who-tab-map').click();
      await expect(page.locator('#whos-who-map-svg')).toBeVisible();
      await expect(page.locator('#whos-who-map-list li')).not.toHaveCount(0);

      await page.mouse.click(0, 0);
      await checkAccessibility(page, testInfo, {
        name: `whos-who map ${theme} theme`,
        viewport: { width: 1280, height: 720 },
        colorScheme: theme === 'dark' || theme === 'high-contrast' ? 'dark' : 'light',
        forcedColors: 'none',
        reducedMotion: 'no-preference',
      });
    });
  }

  test('renders deterministic accessible SVG Map view without spoilers, supports keyboard navigation, and passes forced-colors and reduced-motion axe checks', async ({
    page,
  }, testInfo) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, createTreasureIslandEpub(), 'treasure-island-map.epub');
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');

    await page.locator('#whos-who-toggle').click();
    const listTab = page.locator('#whos-who-tab-list');
    const mapTab = page.locator('#whos-who-tab-map');
    const mapSvg = page.locator('#whos-who-map-svg');
    const mapList = page.locator('#whos-who-map-list');

    // Screen-reader-friendly List view is the default
    await expect(listTab).toHaveAttribute('aria-selected', 'true');
    await expect(mapTab).toHaveAttribute('aria-selected', 'false');
    await expect(page.locator('#whos-who-list')).toBeVisible();

    // Switch to Map view using keyboard ArrowRight
    await listTab.focus();
    await page.keyboard.press('ArrowRight');
    await expect(mapTab).toBeFocused();
    await expect(mapTab).toHaveAttribute('aria-selected', 'true');
    await expect(mapSvg).toBeVisible();
    await expect(mapSvg).toHaveAttribute('role', 'img');
    await expect(mapSvg.locator('title')).toHaveText('Character relationship map so far');

    // Chapter 1 nodes & edges appear; Chapter 2 characters MUST NOT appear (no-spoiler rule)
    await expect(mapSvg).toContainText('Jim Hawkins');
    await expect(mapSvg).toContainText('Billy Bones');
    await expect(mapSvg).not.toContainText('Silver');
    await expect(mapSvg).not.toContainText('Trelawney');
    await expect(mapSvg.locator('g.whos-who-map-edge')).not.toHaveCount(0);

    // Equivalent screen-reader/keyboard connections list matches Chapter 1
    await expect(mapList).toContainText('Jim Hawkins');
    await expect(mapList).not.toContainText('Silver');

    // Advance to Chapter 2: map grows with Silver & Trelawney nodes and edges
    await page.locator('#next-section').click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    await expect(mapSvg).toContainText('Silver');
    await expect(mapSvg).toContainText('Trelawney');
    await expect(mapList).toContainText('Silver');
    await expect(mapList).toContainText('Trelawney');

    // Verify forced-colors + reduced-motion accessibility on the Map view
    await page.emulateMedia({
      colorScheme: 'dark',
      forcedColors: 'active',
      reducedMotion: 'reduce',
    });
    await page.mouse.click(0, 0);
    await checkAccessibility(page, testInfo, {
      name: 'whos-who map forced-colors reduced-motion',
      viewport: { width: 1280, height: 720 },
      colorScheme: 'dark',
      forcedColors: 'active',
      reducedMotion: 'reduce',
    });

    await page.emulateMedia({
      colorScheme: 'light',
      forcedColors: 'none',
      reducedMotion: 'no-preference',
    });

    // Activate a Chapter 1 relation passage link from the Map connections list via keyboard Enter
    const ch1RelationLink = mapList
      .locator('a.whos-who-relation-link', { hasText: 'Chapter 1: At the Benbow Inn' })
      .first();
    await ch1RelationLink.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');

    // Navigating back to Chapter 1 MUST remove Chapter 2 nodes/edges from the Map (no-spoiler)
    await expect(mapSvg).not.toContainText('Silver');
    await expect(mapSvg).not.toContainText('Trelawney');
    await expect(mapList).not.toContainText('Silver');

    expect(pageErrors).toEqual([]);
  });

  test('renders Family tree (only when families exist) and Timeline of events read so far without spoilers, supports keyboard navigation, and passes axe scans in all themes and forced colors', async ({
    page,
  }, testInfo) => {
    test.slow();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

    const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:77777777-cccc-4ddd-8eee-ffffffffffff</dc:identifier>
    <dc:title>Treasure Island Family and Timeline</dc:title>
    <dc:creator>Robert Louis Stevenson</dc:creator>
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
        <li><a href="chapter1.xhtml">Chapter 1: At the Benbow Inn</a></li>
        <li><a href="chapter2.xhtml">Chapter 2: The Hawkins Household</a></li>
      </ol>
    </nav>
  </body>
</html>`;

    // Chapter 1: No explicit kinship words yet -> Family tab must stay hidden (no spoilers)
    const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1: At the Benbow Inn</title></head>
  <body>
    <h1>Chapter 1: At the Benbow Inn</h1>
    <p>Billy Bones arrived at the Benbow Inn before dusk with his heavy sea-chest.</p>
    <p>"Bring me a glass of rum, Jim Hawkins," said Billy Bones.</p>
    <p>"Right away, Billy Bones," replied Jim Hawkins.</p>
    <p>"Keep a sharp watch on the road, Jim Hawkins," warned Billy Bones.</p>
    <p>That evening Dr. Livesey examined the innkeeper and warned Billy Bones to keep his temper.</p>
    <p>Dr. Livesey handed his cloak to Jim Hawkins before riding back to the village.</p>
  </body>
</html>`;

    // Chapter 2: Introduces explicit kinship (mother, father) + shared surname weak member
    const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2: The Hawkins Household</title></head>
  <body>
    <h1>Chapter 2: The Hawkins Household</h1>
    <p>The next morning Mrs. Sarah Hawkins and Mr. Arthur Hawkins opened the parlor shutters.</p>
    <p>The next morning Jim Hawkins helped his mother, Mrs. Sarah Hawkins, lock the parlor shutters.</p>
    <p>Mrs. Sarah Hawkins greeted her husband, Mr. Arthur Hawkins, beside the hearth.</p>
    <p>Mr. Arthur Hawkins warned Jim Hawkins and Mrs. Sarah Hawkins that rough weather was approaching.</p>
    <p>Weeks later, Thomas Hawkins arrived at the inn gate and handed a sealed parcel to Dr. Livesey.</p>
    <p>"Take this chart to Bristol, Jim Hawkins," declared Thomas Hawkins.</p>
    <p>"We shall sail at dawn, Thomas Hawkins," answered Dr. Livesey.</p>
  </body>
</html>`;

    const epubBuffer = buildZipBuffer([
      { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
      { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/chapter2.xhtml', data: ch2, method: ZIP_METHOD_DEFLATE },
    ]);

    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, epubBuffer, 'treasure-island-family-timeline.epub');
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');

    await page.locator('#whos-who-toggle').click();
    await expect(page.locator('#whos-who-panel')).toBeVisible();
    await expect(page.locator('#whos-who-list li')).not.toHaveCount(0);

    const familyTab = page.locator('#whos-who-tab-family');
    const timelineTab = page.locator('#whos-who-tab-timeline');
    const familySvg = page.locator('#whos-who-family-svg');
    const familyList = page.locator('#whos-who-family-list');
    const timelineList = page.locator('#whos-who-timeline-list');

    // On Chapter 1, no explicit kinship has been read -> Family tab MUST be hidden
    await expect(familyTab).toBeHidden();

    // Switch to Timeline via keyboard End key -> shows only Chapter 1 (no spoilers)
    await page.locator('#whos-who-tab-list').focus();
    await page.keyboard.press('End');
    await expect(timelineTab).toBeFocused();
    await expect(timelineTab).toHaveAttribute('aria-selected', 'true');
    await expect(timelineList).toBeVisible();
    await expect(timelineList.locator('li.whos-who-timeline-item')).toHaveCount(1);
    await expect(timelineList).toContainText('Chapter 1: At the Benbow Inn');
    await expect(timelineList).toContainText('Billy Bones arrived at the Benbow Inn before dusk with his heavy sea-chest.');
    await expect(timelineList).not.toContainText('Chapter 2');
    await expect(timelineList).not.toContainText('Sarah Hawkins');

    // Advance to Chapter 2 -> Family tab appears and Timeline grows to 2 chapters
    await page.locator('#next-section').click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');

    await expect(timelineList.locator('li.whos-who-timeline-item')).toHaveCount(2);
    await expect(timelineList).toContainText('Chapter 2: The Hawkins Household');
    await expect(timelineList).toContainText('Mrs. Sarah Hawkins');

    // Family tab is now visible; activate it via keyboard ArrowLeft from Timeline
    await expect(familyTab).toBeVisible();
    await timelineTab.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(familyTab).toBeFocused();
    await expect(familyTab).toHaveAttribute('aria-selected', 'true');
    await expect(familySvg).toBeVisible();
    await expect(familySvg).toHaveAttribute('role', 'img');
    await expect(familySvg.locator('title')).toHaveText('Family tree so far');
    await expect(familySvg).toContainText('Hawkins family');
    await expect(familySvg).toContainText('Jim Hawkins');
    await expect(familySvg).toContainText('Mrs. Sarah Hawkins');

    // Accessible Family list cites passages and marks weak surname evidence
    await expect(familyList).toContainText('Hawkins family');
    await expect(familyList).toContainText('Chapter 2: The Hawkins Household');
    await expect(familyList).toContainText('shared surname (weak)');

    // Scan Family tree and Timeline in all four themes with axe-core
    for (const theme of ['light', 'sepia', 'dark', 'high-contrast'] as const) {
      await openReadingSettings(page);
      await page.locator('#typography-theme').selectOption(theme);
      await page.locator('#whos-who-toggle').click();
      await expect(page.locator('#whos-who-panel')).toBeVisible();

      await familyTab.click();
      await expect(familySvg).toBeVisible();
      await page.mouse.click(0, 0);
      await checkAccessibility(page, testInfo, {
        name: `whos-who family ${theme} theme`,
        viewport: { width: 1280, height: 720 },
        colorScheme: theme === 'dark' || theme === 'high-contrast' ? 'dark' : 'light',
        forcedColors: 'none',
        reducedMotion: 'no-preference',
      });

      await timelineTab.click();
      await expect(timelineList).toBeVisible();
      await page.mouse.click(0, 0);
      await checkAccessibility(page, testInfo, {
        name: `whos-who timeline ${theme} theme`,
        viewport: { width: 1280, height: 720 },
        colorScheme: theme === 'dark' || theme === 'high-contrast' ? 'dark' : 'light',
        forcedColors: 'none',
        reducedMotion: 'no-preference',
      });
    }

    // Verify forced-colors + reduced-motion accessibility on both views
    await page.emulateMedia({
      colorScheme: 'dark',
      forcedColors: 'active',
      reducedMotion: 'reduce',
    });
    await familyTab.click();
    await expect(familySvg).toBeVisible();
    await page.mouse.click(0, 0);
    await checkAccessibility(page, testInfo, {
      name: 'whos-who family forced-colors reduced-motion',
      viewport: { width: 1280, height: 720 },
      colorScheme: 'dark',
      forcedColors: 'active',
      reducedMotion: 'reduce',
    });

    await timelineTab.click();
    await expect(timelineList).toBeVisible();
    await page.mouse.click(0, 0);
    await checkAccessibility(page, testInfo, {
      name: 'whos-who timeline forced-colors reduced-motion',
      viewport: { width: 1280, height: 720 },
      colorScheme: 'dark',
      forcedColors: 'active',
      reducedMotion: 'reduce',
    });

    await page.emulateMedia({
      colorScheme: 'light',
      forcedColors: 'none',
      reducedMotion: 'no-preference',
    });

    // Activate a Chapter 1 verbatim event link from Timeline via keyboard Enter ->
    // navigates back to Chapter 1, removes Chapter 2 from Timeline, and hides Family tab (no spoilers)
    const ch1EventLink = timelineList
      .locator('li[data-section-index="0"] a[data-timeline-kind="event"]')
      .first();
    await ch1EventLink.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    await expect(timelineList.locator('li.whos-who-timeline-item')).toHaveCount(1);
    await expect(timelineList).not.toContainText('Chapter 2');
    await expect(familyTab).toBeHidden();

    expect(pageErrors).toEqual([]);
  });

  for (const viewport of [
    { width: 640, height: 360 },
    { width: 360, height: 640 },
  ]) {
    test(`scrolls Map and Family tabpanels vertically at ${viewport.width}x${viewport.height} without collapsing lists or overflowing horizontally`, async ({
      page,
    }) => {
      const pageErrors: string[] = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));

      const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

      const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:77777777-3434-4545-8686-909090909090</dc:identifier>
    <dc:title>Treasure Island Scroll Check</dc:title>
    <dc:creator>Robert Louis Stevenson</dc:creator>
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
        <li><a href="chapter1.xhtml">Chapter 1: The Hawkins Household</a></li>
        <li><a href="chapter2.xhtml">Chapter 2: At the Bristol Docks</a></li>
      </ol>
    </nav>
  </body>
</html>`;

      const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1: The Hawkins Household</title></head>
  <body>
    <h1>Chapter 1: The Hawkins Household</h1>
    <p>Jim Hawkins, Mrs. Sarah Hawkins, and Mr. Arthur Hawkins gathered at the Benbow Inn.</p>
    <p>Jim Hawkins helped his mother, Mrs. Sarah Hawkins, tend the hearth of the Benbow Inn.</p>
    <p>Mrs. Sarah Hawkins greeted her husband, Mr. Arthur Hawkins, beside the parlor door.</p>
    <p>Mr. Arthur Hawkins warned Jim Hawkins and Mrs. Sarah Hawkins about the storm.</p>
    <p>"Bring me a glass of rum, Jim Hawkins," said Billy Bones.</p>
    <p>"Right away, Billy Bones," replied Jim Hawkins.</p>
    <p>Dr. Livesey rode in from the village and warned Billy Bones to keep his temper.</p>
  </body>
</html>`;

      const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2: At the Bristol Docks</title></head>
  <body>
    <h1>Chapter 2: At the Bristol Docks</h1>
    <p>Morning light settled over the Bristol harbor as the crew prepared to sail.</p>
  </body>
</html>`;

      const epubBuffer = buildZipBuffer([
        { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
        { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
        { name: 'OEBPS/chapter2.xhtml', data: ch2, method: ZIP_METHOD_DEFLATE },
      ]);

      await page.setViewportSize(viewport);
      await openEpubBuffer(
        page,
        epubBuffer,
        `treasure-island-scroll-${viewport.width}x${viewport.height}.epub`,
      );
      await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
      await page.locator('#next-section').click();
      await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');

      await toggleWhosWho(page);
      await expect(page.locator('#whos-who-panel')).toBeVisible();
      await expect(page.locator('#whos-who-list li')).not.toHaveCount(0);

      // Map tabpanel: .bottom-sheet-content scrolls as one container, non-collapsed Connections list, reachable Scene illustrations
      await page.locator('#whos-who-tab-map').click();
      await expect(page.locator('#whos-who-map-svg')).toBeVisible();
      await expect(page.locator('#whos-who-map-list li')).not.toHaveCount(0);

      const mapState = await page.evaluate(() => {
        const sheetContent = document.querySelector<HTMLElement>('.bottom-sheet-content')!;
        const panel = document.getElementById('whos-who-tabpanel-map')!;
        const list = document.getElementById('whos-who-map-list')!;
        const sheetStyle = getComputedStyle(sheetContent);
        const panelStyle = getComputedStyle(panel);
        const listStyle = getComputedStyle(list);
        return {
          sheetOverflowY: sheetStyle.overflowY,
          sheetScrollHeight: sheetContent.scrollHeight,
          sheetClientHeight: sheetContent.clientHeight,
          panelOverflowY: panelStyle.overflowY,
          listOverflowY: listStyle.overflowY,
          listClientHeight: list.clientHeight,
          pageScrollWidth: document.documentElement.scrollWidth,
        };
      });
      expect(mapState.sheetOverflowY).toBe('auto');
      expect(mapState.sheetScrollHeight).toBeGreaterThan(mapState.sheetClientHeight);
      expect(mapState.panelOverflowY).toBe('visible');
      expect(mapState.listOverflowY).toBe('visible');
      expect(mapState.listClientHeight).toBeGreaterThan(40);
      expect(mapState.pageScrollWidth).toBeLessThanOrEqual(viewport.width);

      // Focusing a Connections link scrolls it into the visible bottom sheet viewport
      const firstMapLink = page.locator('#whos-who-map-list a.whos-who-relation-link').first();
      await firstMapLink.focus();
      const focusedMapLinkPos = await page.evaluate(() => {
        const sheetContent = document.querySelector<HTMLElement>('.bottom-sheet-content')!;
        const link = document.querySelector<HTMLElement>('#whos-who-map-list a.whos-who-relation-link')!;
        const sheetRect = sheetContent.getBoundingClientRect();
        const linkRect = link.getBoundingClientRect();
        return {
          scrollTop: sheetContent.scrollTop,
          visible: linkRect.top < sheetRect.bottom && linkRect.bottom > sheetRect.top,
        };
      });
      expect(focusedMapLinkPos.scrollTop).toBeGreaterThan(0);
      expect(focusedMapLinkPos.visible).toBe(true);

      // Scene illustrations section scrolls into view below Connections list
      const illustrationsPos = await page.evaluate(() => {
        const sheetContent = document.querySelector<HTMLElement>('.bottom-sheet-content')!;
        const heading = document.getElementById('whos-who-illustrations-heading')!;
        heading.scrollIntoView({ block: 'nearest' });
        const sheetRect = sheetContent.getBoundingClientRect();
        const headingRect = heading.getBoundingClientRect();
        return {
          scrollTop: sheetContent.scrollTop,
          visible: headingRect.top >= sheetRect.top - 1 && headingRect.bottom <= sheetRect.bottom + 1,
        };
      });
      expect(illustrationsPos.scrollTop).toBeGreaterThan(0);
      expect(illustrationsPos.visible).toBe(true);

      // Family tabpanel: .bottom-sheet-content scrolls as one container, non-collapsed Families list
      await page.locator('#whos-who-tab-family').click();
      await expect(page.locator('#whos-who-family-svg')).toBeVisible();
      await expect(page.locator('#whos-who-family-list li')).not.toHaveCount(0);

      const familyState = await page.evaluate(() => {
        const sheetContent = document.querySelector<HTMLElement>('.bottom-sheet-content')!;
        const panel = document.getElementById('whos-who-tabpanel-family')!;
        const list = document.getElementById('whos-who-family-list')!;
        const sheetStyle = getComputedStyle(sheetContent);
        const panelStyle = getComputedStyle(panel);
        const listStyle = getComputedStyle(list);
        return {
          sheetOverflowY: sheetStyle.overflowY,
          sheetScrollHeight: sheetContent.scrollHeight,
          sheetClientHeight: sheetContent.clientHeight,
          panelOverflowY: panelStyle.overflowY,
          listOverflowY: listStyle.overflowY,
          listClientHeight: list.clientHeight,
          pageScrollWidth: document.documentElement.scrollWidth,
        };
      });
      expect(familyState.sheetOverflowY).toBe('auto');
      expect(familyState.sheetScrollHeight).toBeGreaterThan(familyState.sheetClientHeight);
      expect(familyState.panelOverflowY).toBe('visible');
      expect(familyState.listOverflowY).toBe('visible');
      expect(familyState.listClientHeight).toBeGreaterThan(40);
      expect(familyState.pageScrollWidth).toBeLessThanOrEqual(viewport.width);

      // Focusing a Families list link scrolls it into the visible bottom sheet viewport
      const firstFamilyLink = page.locator('#whos-who-family-list a.whos-who-relation-link').first();
      await firstFamilyLink.focus();
      const focusedFamilyLinkPos = await page.evaluate(() => {
        const sheetContent = document.querySelector<HTMLElement>('.bottom-sheet-content')!;
        const link = document.querySelector<HTMLElement>('#whos-who-family-list a.whos-who-relation-link')!;
        const sheetRect = sheetContent.getBoundingClientRect();
        const linkRect = link.getBoundingClientRect();
        return {
          scrollTop: sheetContent.scrollTop,
          visible: linkRect.top < sheetRect.bottom && linkRect.bottom > sheetRect.top,
        };
      });
      expect(focusedFamilyLinkPos.scrollTop).toBeGreaterThan(0);
      expect(focusedFamilyLinkPos.visible).toBe(true);

      // Timeline tabpanel avoids nested scroll traps inside .bottom-sheet-content
      await page.locator('#whos-who-tab-timeline').click();
      await expect(page.locator('#whos-who-timeline-list')).toBeVisible();
      const timelineState = await page.evaluate(() => {
        const panel = document.getElementById('whos-who-tabpanel-timeline')!;
        const list = document.getElementById('whos-who-timeline-list')!;
        return {
          panelOverflowY: getComputedStyle(panel).overflowY,
          listOverflowY: getComputedStyle(list).overflowY,
        };
      });
      expect(timelineState.panelOverflowY).toBe('visible');
      expect(timelineState.listOverflowY).toBe('visible');

      expect(pageErrors).toEqual([]);
    });
  }

  test('renders visible Relationship Map and Family Tree SVG edges, node pill borders, and opaque canvases across themes and contrast modes', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

    const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:77777777-eeee-4fff-8000-111122223333</dc:identifier>
    <dc:title>Treasure Island Token Regression</dc:title>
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
    <p>Jim Hawkins, Mrs. Sarah Hawkins, and Mr. Arthur Hawkins gathered at the Benbow Inn.</p>
    <p>Jim Hawkins helped his mother, Mrs. Sarah Hawkins, tend the hearth of the Benbow Inn.</p>
    <p>Mrs. Sarah Hawkins greeted her husband, Mr. Arthur Hawkins, beside the doorway.</p>
    <p>"Bring me a glass of rum, Jim Hawkins," said Billy Bones.</p>
    <p>"Right away, Billy Bones," replied Jim Hawkins.</p>
    <p>Dr. Livesey stood quietly beside Mrs. Sarah Hawkins and warned Billy Bones.</p>
  </body>
</html>`;

    const epubBuffer = buildZipBuffer([
      { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
      { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
    ]);

    const readMapAndFamilyStyles = async () => {
      await page.locator('#whos-who-tab-map').click();
      await expect(page.locator('#whos-who-map-svg')).toBeVisible();

      // Click a node that has connected edges so .is-connected is active
      const firstNode = page.locator('#whos-who-map-svg g.whos-who-map-node').first();
      await firstNode.click();
      await expect(page.locator('#whos-who-map-svg g.whos-who-map-edge.is-connected').first()).toBeVisible();

      const mapStyles = await page.evaluate(() => {
        const explicitLine = document.querySelector<SVGElement>(
          '#whos-who-map-svg .whos-who-map-edge--explicit .whos-who-map-edge-line',
        );
        const talksToLine = document.querySelector<SVGElement>(
          '#whos-who-map-svg .whos-who-map-edge--talks-to .whos-who-map-edge-line',
        );
        const connectedLine = document.querySelector<SVGElement>(
          '#whos-who-map-svg .whos-who-map-edge.is-connected .whos-who-map-edge-line',
        );
        const nodePill = document.querySelector<HTMLElement>(
          '#whos-who-map-svg .whos-who-map-node:not(.is-active) .whos-who-map-node-pill',
        );
        const canvas = document.querySelector<HTMLElement>('#whos-who-tabpanel-map .whos-who-map-canvas');

        return {
          explicitStroke: explicitLine ? getComputedStyle(explicitLine).stroke : null,
          talksToStroke: talksToLine ? getComputedStyle(talksToLine).stroke : null,
          connectedStroke: connectedLine ? getComputedStyle(connectedLine).stroke : null,
          nodePillBorderStyle: nodePill ? getComputedStyle(nodePill).borderTopStyle : null,
          nodePillBorderWidth: nodePill ? parseFloat(getComputedStyle(nodePill).borderTopWidth) : 0,
          canvasBg: canvas ? getComputedStyle(canvas).backgroundColor : null,
        };
      });

      await page.locator('#whos-who-tab-family').click();
      await expect(page.locator('#whos-who-family-svg')).toBeVisible();

      const familyStyles = await page.evaluate(() => {
        const edgeLine = document.querySelector<SVGElement>(
          '#whos-who-family-svg .whos-who-family-edge:not(.whos-who-family-edge--weak) .whos-who-family-edge-line',
        );
        const canvas = document.querySelector<HTMLElement>('#whos-who-tabpanel-family .whos-who-map-canvas');
        return {
          familyStroke: edgeLine ? getComputedStyle(edgeLine).stroke : null,
          familyCanvasBg: canvas ? getComputedStyle(canvas).backgroundColor : null,
        };
      });

      return { ...mapStyles, ...familyStyles };
    };

    const assertVisibleStyles = (
      styles: Awaited<ReturnType<typeof readMapAndFamilyStyles>>,
      expectedFg: string,
      expectedBg: string,
    ) => {
      expect(styles.explicitStroke).toBe(expectedFg);
      expect(styles.talksToStroke).toBe(expectedFg);
      expect(styles.connectedStroke).toBe(expectedFg);
      expect(styles.familyStroke).toBe(expectedFg);
      expect(styles.nodePillBorderStyle).not.toBe('none');
      expect(styles.nodePillBorderWidth).toBeGreaterThan(0);
      expect(styles.canvasBg).toBe(expectedBg);
      expect(styles.familyCanvasBg).toBe(expectedBg);
    };

    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, epubBuffer, 'treasure-island-tokens.epub');
    await page.locator('#whos-who-toggle').click();
    await expect(page.locator('#whos-who-panel')).toBeVisible();

    // 1. System dark mode without explicit data-theme attribute
    await page.emulateMedia({ colorScheme: 'dark', contrast: 'no-preference', forcedColors: 'none' });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.hasAttribute('data-theme')))
      .toBe(false);
    assertVisibleStyles(await readMapAndFamilyStyles(), 'rgb(230, 224, 214)', 'rgb(27, 25, 23)');

    // 2. prefers-contrast: more (light and dark) without explicit data-theme attribute
    await page.emulateMedia({ colorScheme: 'light', contrast: 'more', forcedColors: 'none' });
    assertVisibleStyles(await readMapAndFamilyStyles(), 'rgb(0, 0, 0)', 'rgb(255, 255, 255)');

    await page.emulateMedia({ colorScheme: 'dark', contrast: 'more', forcedColors: 'none' });
    assertVisibleStyles(await readMapAndFamilyStyles(), 'rgb(255, 255, 255)', 'rgb(0, 0, 0)');

    await page.emulateMedia({ colorScheme: 'light', contrast: 'no-preference', forcedColors: 'none' });

    // 3. All four explicit themes
    const themeExpectations = [
      { theme: 'light', fg: 'rgb(44, 40, 36)', bg: 'rgb(249, 246, 240)' },
      { theme: 'sepia', fg: 'rgb(44, 33, 21)', bg: 'rgb(244, 236, 216)' },
      { theme: 'dark', fg: 'rgb(230, 224, 214)', bg: 'rgb(27, 25, 23)' },
      { theme: 'high-contrast', fg: 'rgb(255, 255, 255)', bg: 'rgb(0, 0, 0)' },
    ] as const;

    for (const { theme, fg, bg } of themeExpectations) {
      await openReadingSettings(page);
      await page.locator('#typography-theme').selectOption(theme);
      await page.locator('#whos-who-toggle').click();
      await expect(page.locator('#whos-who-panel')).toBeVisible();

      assertVisibleStyles(await readMapAndFamilyStyles(), fg, bg);
    }

    expect(pageErrors).toEqual([]);
  });

  test('keeps active tabpanel visible with #whos-who-empty inside it on empty books and exposes polite loading status with zero axe violations', async ({
    page,
  }, testInfo) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

    const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:77777777-eeee-4111-8222-333333333333</dc:identifier>
    <dc:title>Quiet Harbor</dc:title>
    <dc:creator>Test Author</dc:creator>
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
        <li><a href="chapter1.xhtml">Chapter 1: Still Water</a></li>
      </ol>
    </nav>
  </body>
</html>`;

    const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1: Still Water</title></head>
  <body>
    <h1>Chapter 1: Still Water</h1>
    <p>Waves lapped gently against the timber pilings as morning fog drifted across the quiet bay.</p>
  </body>
</html>`;

    const emptyBookBuffer = buildZipBuffer([
      { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
      { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
    ]);

    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, emptyBookBuffer, 'quiet-harbor.epub');
    await page.locator('#whos-who-toggle').click();
    await expect(page.locator('#whos-who-panel')).toBeVisible();

    // Loading state has polite live region semantics
    const loadingEl = page.locator('#whos-who-loading');
    await expect(loadingEl).toHaveAttribute('role', 'status');
    await expect(loadingEl).toHaveAttribute('aria-live', 'polite');

    // List tabpanel stays visible and owns #whos-who-empty
    await expect(page.locator('#whos-who-tab-list')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#whos-who-tabpanel-list')).toBeVisible();
    await expect(page.locator('#whos-who-tabpanel-list #whos-who-empty')).toBeVisible();

    await page.mouse.click(0, 0);
    await checkAccessibility(page, testInfo, {
      name: 'whos-who empty list tabpanel light',
      viewport: { width: 1280, height: 720 },
      colorScheme: 'light',
      forcedColors: 'none',
      reducedMotion: 'no-preference',
    });

    // Map tabpanel stays visible and owns #whos-who-empty when switching tabs via keyboard
    await page.locator('#whos-who-tab-list').focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#whos-who-tab-map')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#whos-who-tabpanel-map')).toBeVisible();
    await expect(page.locator('#whos-who-tabpanel-map #whos-who-empty')).toBeVisible();

    expect(pageErrors).toEqual([]);
  });

  test('supports keyboard Relationship Map node selection with zero axe violations', async ({
    page,
  }, testInfo) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, createTreasureIslandEpub(), 'treasure-island-map-kb.epub');
    await page.locator('#whos-who-toggle').click();
    await page.locator('#whos-who-tab-map').click();
    await expect(page.locator('#whos-who-map-svg')).toBeVisible();

    const selectBtn = page
      .locator('#whos-who-map-list button.whos-who-map-select-btn', { hasText: 'Highlight' })
      .first();
    await expect(selectBtn).toBeVisible();
    await expect(selectBtn).toHaveAttribute('aria-pressed', 'false');

    // Keyboard Enter activates selection and highlights matching SVG node and connected edges
    await selectBtn.focus();
    await page.keyboard.press('Enter');
    await expect(selectBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#whos-who-map-svg g.whos-who-map-node.is-active')).toHaveCount(1);
    await expect(page.locator('#whos-who-map-svg g.whos-who-map-edge.is-connected').first()).toBeVisible();
    await expect(page.locator('#whos-who-map-list li.is-active')).toHaveAttribute('aria-current', 'true');

    await page.mouse.click(0, 0);
    await checkAccessibility(page, testInfo, {
      name: 'whos-who map keyboard-selected light',
      viewport: { width: 1280, height: 720 },
      colorScheme: 'light',
      forcedColors: 'none',
      reducedMotion: 'no-preference',
    });

    // Keyboard Space toggles selection back off
    await selectBtn.focus();
    await page.keyboard.press('Space');
    await expect(selectBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#whos-who-map-svg g.whos-who-map-node.is-active')).toHaveCount(0);

    expect(pageErrors).toEqual([]);
  });

  /**
   * Builds a small, completely invented Gutenberg-shaped EPUB in memory:
   * - Section 1: Project Gutenberg header, title page, imprint, Transcriber's Note,
   *   Preface signed by a non-author critic, and List of Illustrations.
   * - Section 2: Multiple chapters (CHAPTER I., CHAPTER II., CHAPTER III.) packed
   *   into a single spine file with 18 characters of varying importance so we can
   *   verify in-file chapter titles, importance vs first-appearance list ordering,
   *   and the Relationship Map top-15 default + "Show all" control.
   * - Section 3: Project Gutenberg END marker and licence.
   */
  function createGutenbergShapedEpub(): Buffer {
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
    <dc:title>The Lantern of Saltmere</dc:title>
    <dc:creator>Clara Aldridge</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="front" href="front.xhtml" media-type="application/xhtml+xml"/>
    <item id="part1" href="part1.xhtml" media-type="application/xhtml+xml"/>
    <item id="back" href="back.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="front"/>
    <itemref idref="part1"/>
    <itemref idref="back"/>
  </spine>
</package>`;

    const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Navigation</title></head>
  <body>
    <nav epub:type="toc">
      <h1>Contents</h1>
      <ol>
        <li><a href="front.xhtml">Front Matter</a></li>
        <li><a href="part1.xhtml">Part One (Chapters I-III)</a></li>
        <li><a href="back.xhtml">Back Matter</a></li>
      </ol>
    </nav>
  </body>
</html>`;

    const frontXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Front Matter</title></head>
  <body>
    <p>The Project Gutenberg eBook of The Lantern of Saltmere</p>
    <p>This ebook is for the use of anyone anywhere in the United States and most other parts of the world.</p>
    <p>Title: The Lantern of Saltmere</p>
    <p>Author: Clara Aldridge</p>
    <p>Produced by Milo Fenwick and the Online Distributed Proofreading Team</p>
    <p>*** START OF THE PROJECT GUTENBERG EBOOK THE LANTERN OF SALTMERE ***</p>
    <h1>THE LANTERN OF SALTMERE</h1>
    <p>BY CLARA ALDRIDGE</p>
    <p>WITH ILLUSTRATIONS BY THEODORE VANCE</p>
    <p>LONDON: ALDER &amp; PINE PRESS, 1894</p>
    <h2>TRANSCRIBER'S NOTE</h2>
    <p>Typographical errors were corrected by Milo Fenwick and Arthur Pendelton.</p>
    <h2>PREFACE.</h2>
    <p>In this coastal chronicle, Clara Aldridge crafts an atmospheric harbour mystery admired by critic Sir Oswald Merriweather.</p>
    <p>Herbert Bellamy.</p>
    <p>July 1894.</p>
    <h2>LIST OF ILLUSTRATIONS</h2>
    <p>Frontispiece by Theodore Vance ... facing p. 1</p>
  </body>
</html>`;

    const part1Xhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Part One (Chapters I-III)</title></head>
  <body>
    <h2>CHAPTER I.</h2>
    <p>Orson Fenwick swept the quay before dawn and then Orson Fenwick departed for the hills.</p>
    <p>Maren Halstead and Corbin Vane met beside the brass beacon with Bramwell Halstead and Tamsin Rowan.</p>
    <p>"Keep the lantern steady, Corbin Vane," said Maren Halstead. "The tide turns fast tonight," replied Corbin Vane.</p>
    <p>"We shall signal the cutter," said Maren Halstead to Bramwell Halstead. "I brought extra oil," answered Bramwell Halstead.</p>
    <p>"Watch the northern shoal," said Tamsin Rowan to Maren Halstead. "I see the masthead light," replied Maren Halstead.</p>
    <p>Doria Lockridge walked past Vespera Dunstan and Theron Kettlewell near the customs house. Doria Lockridge nodded to Vespera Dunstan while Theron Kettlewell locked the shutter.</p>
    <h2>CHAPTER II.</h2>
    <p>Sabine Redfern greeted Caleb Tarrant and Nadia Ashworth on the salt marsh. Sabine Redfern handed Caleb Tarrant a sealed chart while Nadia Ashworth checked the compass.</p>
    <p>Gareth Whitmore stood beside Linnea Lindholm and Darius Greaves at the boathouse. Gareth Whitmore called to Linnea Lindholm and Darius Greaves as the skiff landed.</p>
    <p>"Have you seen the pilot boat?" asked Maren Halstead. "Corbin Vane signalled from the headland," replied Sabine Redfern.</p>
    <p>"Bring the logbook indoors, Maren Halstead," said Corbin Vane. "At once, Corbin Vane," answered Maren Halstead.</p>
    <h2>CHAPTER III.</h2>
    <p>Opal Merrick welcomed Kieran Calloway, Rowena Falkirk, Stellan Mercer, and Alaric Mercer inside the bell tower.</p>
    <p>Opal Merrick poured tea for Kieran Calloway and Rowena Falkirk while Stellan Mercer spoke quietly with Alaric Mercer.</p>
    <p>"The fog has cleared over Saltmere," said Maren Halstead to Opal Merrick. "Then Corbin Vane may bring the schooner home," replied Maren Halstead.</p>
  </body>
</html>`;

    const backXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Back Matter</title></head>
  <body>
    <p>*** END OF THE PROJECT GUTENBERG EBOOK THE LANTERN OF SALTMERE ***</p>
    <h2>THE FULL PROJECT GUTENBERG LICENSE</h2>
    <p>Project Gutenberg Literary Archive Foundation. Section 1. General Terms of Use.</p>
    <p>Professor Gregory Newby and Michael Hart established the archive for public-domain works. Gregory Newby and Michael Hart maintained the foundation.</p>
  </body>
</html>`;

    return buildZipBuffer([
      { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
      { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/front.xhtml', data: frontXhtml, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/part1.xhtml', data: part1Xhtml, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/back.xhtml', data: backXhtml, method: ZIP_METHOD_DEFLATE },
    ]);
  }

  test('excludes front/back matter while keeping it readable, splits in-file chapters, ranks by importance, and caps Map SVG to top 15 with Show all', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, createGutenbergShapedEpub(), 'lantern-of-saltmere.epub');
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 3');

    // Front matter remains readable in the reader iframe
    const frontFrame = getContentFrame(page);
    await expect(frontFrame.locator('body')).toContainText('Herbert Bellamy');
    await expect(frontFrame.locator('body')).toContainText('THE LANTERN OF SALTMERE');

    // Open Who's who on Front Matter: no front-matter names leak into Who's who
    await page.locator('#whos-who-toggle').click();
    await expect(page.locator('#whos-who-panel')).toBeVisible();
    await expect(page.locator('#whos-who-count')).toHaveText('0 characters so far');
    await expect(page.locator('#whos-who-empty')).toBeVisible();

    // Advance to Section 2 (Part One, page 1): only CHAPTER I. is read so far (strict no-spoiler)
    await page.locator('#next-section').click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 3');
    await expect(page.locator('#whos-who-list')).toContainText('Maren Halstead');
    await expect(page.locator('#whos-who-list')).toContainText('CHAPTER I.');
    await expect(page.locator('#whos-who-list')).not.toContainText('Part One (Chapters I-III)');
    await expect(page.locator('#whos-who-list')).not.toContainText('Opal Merrick');

    // Advance to Section 3 (Back Matter): all 3 chapters of Part One are now read so far,
    // while Back Matter (PG licence) remains readable in the reader and excluded from Who's who
    await page.locator('#next-section').click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 3 of 3');
    const backFrame = getContentFrame(page);
    await expect(backFrame.locator('body')).toContainText('THE FULL PROJECT GUTENBERG LICENSE');
    await expect(backFrame.locator('body')).toContainText('Gregory Newby');

    const listItems = page.locator('#whos-who-list > li');
    await expect
      .poll(async () => listItems.count())
      .toBeGreaterThanOrEqual(16);

    const listText = await page.locator('#whos-who-list').innerText();
    // Front- and back-matter names must NOT appear
    expect(listText).not.toContain('Herbert Bellamy');
    expect(listText).not.toContain('Milo Fenwick');
    expect(listText).not.toContain('Clara Aldridge');
    expect(listText).not.toContain('Theodore Vance');
    expect(listText).not.toContain('Arthur Pendelton');
    expect(listText).not.toContain('Gregory Newby');
    expect(listText).not.toContain('Michael Hart');
    // In-file chapter headings appear instead of spine file title
    expect(listText).toContain('CHAPTER I.');
    expect(listText).toContain('CHAPTER II.');
    expect(listText).toContain('CHAPTER III.');
    expect(listText).not.toContain('Part One (Chapters I-III)');

    // Default sort is importance: Maren Halstead (most active) appears before Orson Fenwick (earliest minor)
    await expect(page.locator('#whos-who-sort')).toHaveValue('importance');
    const importanceHeadings = await page.locator('#whos-who-list > li h3').allInnerTexts();
    const marenImpIdx = importanceHeadings.findIndex((h) => h.includes('Maren Halstead'));
    const orsonImpIdx = importanceHeadings.findIndex((h) => h.includes('Orson Fenwick'));
    expect(marenImpIdx).toBe(0);
    expect(orsonImpIdx).toBeGreaterThan(marenImpIdx);

    // Switching sort to first-appearance places Orson Fenwick first
    await page.locator('#whos-who-sort').selectOption('first-appearance');
    await expect(page.locator('#whos-who-sort')).toHaveValue('first-appearance');
    const firstAppHeadings = await page.locator('#whos-who-list > li h3').allInnerTexts();
    const marenFirstIdx = firstAppHeadings.findIndex((h) => h.includes('Maren Halstead'));
    const orsonFirstIdx = firstAppHeadings.findIndex((h) => h.includes('Orson Fenwick'));
    expect(orsonFirstIdx).toBeGreaterThanOrEqual(0);
    expect(orsonFirstIdx).toBeLessThan(marenFirstIdx);

    // Switch back to importance
    await page.locator('#whos-who-sort').selectOption('importance');

    // Timeline tab names the in-file chapters
    await page.locator('#whos-who-tab-timeline').click();
    const timelineText = await page.locator('#whos-who-timeline-list').innerText();
    expect(timelineText).toContain('CHAPTER I.');
    expect(timelineText).toContain('CHAPTER II.');
    expect(timelineText).toContain('CHAPTER III.');
    expect(timelineText).not.toContain('Part One (Chapters I-III)');

    // Relationship Map defaults to top 15 SVG nodes while listing every character in #whos-who-map-list
    await page.locator('#whos-who-tab-map').click();
    await expect(page.locator('#whos-who-map-svg')).toBeVisible();
    const totalCharacters = await page.locator('#whos-who-map-list > li').count();
    expect(totalCharacters).toBeGreaterThan(15);
    await expect(page.locator('#whos-who-map-svg g.whos-who-map-node')).toHaveCount(15);

    const showAllBtn = page.locator('#whos-who-map-show-all');
    await expect(showAllBtn).toBeVisible();
    await expect(showAllBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(showAllBtn).toContainText(`Show all (${totalCharacters})`);

    // Clicking Show all expands SVG to all characters and keeps accessible list complete
    await showAllBtn.click();
    await expect(showAllBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(showAllBtn).toHaveText('Show top 15');
    await expect(page.locator('#whos-who-map-svg g.whos-who-map-node')).toHaveCount(totalCharacters);
    await expect(page.locator('#whos-who-map-list > li')).toHaveCount(totalCharacters);

    // Clicking again collapses SVG back to top 15
    await showAllBtn.click();
    await expect(showAllBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#whos-who-map-svg g.whos-who-map-node')).toHaveCount(15);

    expect(pageErrors).toEqual([]);
  });

  for (const theme of ['light', 'sepia', 'dark', 'high-contrast'] as const) {
    test(`passes axe-core checks on Gutenberg-shaped Who's who List and Map (default + Show all) in ${theme} theme`, async ({
      page,
    }, testInfo) => {
      test.slow();
      await page.setViewportSize({ width: 1280, height: 720 });
      await openEpubBuffer(page, createGutenbergShapedEpub(), `lantern-theme-${theme}.epub`);

      await openReadingSettings(page);
      await page.locator('#typography-theme').selectOption(theme);

      await page.locator('#next-section').click();
      await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 3');
      await page.locator('#next-section').click();
      await expect(page.locator('#section-indicator')).toHaveText('Section 3 of 3');

      await page.locator('#whos-who-toggle').click();
      await expect
        .poll(async () => page.locator('#whos-who-list > li').count())
        .toBeGreaterThan(15);

      await page.mouse.click(0, 0);
      await checkAccessibility(page, testInfo, {
        name: `whos-who gutenberg list ${theme}`,
        viewport: { width: 1280, height: 720 },
        colorScheme: theme === 'dark' || theme === 'high-contrast' ? 'dark' : 'light',
        forcedColors: 'none',
        reducedMotion: 'no-preference',
      });

      await page.locator('#whos-who-tab-map').click();
      await expect(page.locator('#whos-who-map-svg g.whos-who-map-node')).toHaveCount(15);
      await page.mouse.click(0, 0);
      await checkAccessibility(page, testInfo, {
        name: `whos-who gutenberg map top15 ${theme}`,
        viewport: { width: 1280, height: 720 },
        colorScheme: theme === 'dark' || theme === 'high-contrast' ? 'dark' : 'light',
        forcedColors: 'none',
        reducedMotion: 'no-preference',
      });

      await page.locator('#whos-who-map-show-all').click();
      await expect(page.locator('#whos-who-map-show-all')).toHaveAttribute('aria-pressed', 'true');
      await page.mouse.click(0, 0);
      await checkAccessibility(page, testInfo, {
        name: `whos-who gutenberg map show-all ${theme}`,
        viewport: { width: 1280, height: 720 },
        colorScheme: theme === 'dark' || theme === 'high-contrast' ? 'dark' : 'light',
        forcedColors: 'none',
        reducedMotion: 'no-preference',
      });
    });
  }

  test(`passes axe-core checks on Gutenberg-shaped Who's who List and Map (default + Show all) in forced-colors`, async ({
    page,
  }, testInfo) => {
    test.slow();
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.emulateMedia({
      colorScheme: 'dark',
      forcedColors: 'active',
      reducedMotion: 'no-preference',
    });
    await openEpubBuffer(page, createGutenbergShapedEpub(), 'lantern-forced-colors.epub');

    await page.locator('#next-section').click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 3');
    await page.locator('#next-section').click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 3 of 3');

    await page.locator('#whos-who-toggle').click();
    await expect
      .poll(async () => page.locator('#whos-who-list > li').count())
      .toBeGreaterThan(15);

    await page.mouse.click(0, 0);
    await checkAccessibility(page, testInfo, {
      name: 'whos-who gutenberg list forced-colors',
      viewport: { width: 1280, height: 720 },
      colorScheme: 'dark',
      forcedColors: 'active',
      reducedMotion: 'no-preference',
    });

    await page.locator('#whos-who-tab-map').click();
    await expect(page.locator('#whos-who-map-svg g.whos-who-map-node')).toHaveCount(15);
    await page.mouse.click(0, 0);
    await checkAccessibility(page, testInfo, {
      name: 'whos-who gutenberg map top15 forced-colors',
      viewport: { width: 1280, height: 720 },
      colorScheme: 'dark',
      forcedColors: 'active',
      reducedMotion: 'no-preference',
    });

    await page.locator('#whos-who-map-show-all').click();
    await expect(page.locator('#whos-who-map-show-all')).toHaveAttribute('aria-pressed', 'true');
    await page.mouse.click(0, 0);
    await checkAccessibility(page, testInfo, {
      name: 'whos-who gutenberg map show-all forced-colors',
      viewport: { width: 1280, height: 720 },
      colorScheme: 'dark',
      forcedColors: 'active',
      reducedMotion: 'no-preference',
    });
  });

  test('persists multi-chapter AI notes without spoilers, announces honest offline fallback across all 5 themes and 200% zoom with zero axe violations', async ({
    page,
    context,
    offlineGuard,
  }, testInfo) => {
    test.slow();
    await page.setViewportSize({ width: 1280, height: 720 });

    await page.addInitScript(() => {
      const capturedRequests: Array<{ requestKey: string; chapterTextUpToPosition: string }> = [];
      (window as unknown as Record<string, unknown>).__kathaMultiChapterAiRequests = capturedRequests;
      (window as unknown as Record<string, unknown>).__KATHA_AI_TEST_FIXTURES__ = (
        request: {
          chapterTextUpToPosition: string;
          ruleBasedCharacters: Array<{ id: string; mainName: string }>;
        },
        requestKey: string,
      ) => {
        capturedRequests.push({
          requestKey,
          chapterTextUpToPosition: request.chapterTextUpToPosition,
        });

        const jim = request.ruleBasedCharacters.find((c) => c.mainName.includes('Jim'));
        const silver = request.ruleBasedCharacters.find((c) => c.mainName.includes('Silver'));

        if (request.chapterTextUpToPosition.includes('Benbow')) {
          return [
            {
              id: 'ti-ch1-fixture',
              requestKey,
              response: {
                provider: 'fixture',
                model: 'fixture-v1',
                source: 'ai',
                speakerSuggestions: [],
                characterSuggestions: [
                  ...(jim
                    ? [
                        {
                          characterId: jim.id,
                          mainName: jim.mainName,
                          descriptionSoFar: 'Watches guests at the Benbow Inn with Billy Bones.',
                        },
                      ]
                    : []),
                  // Spoiler character from Chapter 2 must be filtered out in Chapter 1
                  {
                    characterId: 'spoiler-silver',
                    mainName: 'Long John Silver',
                    descriptionSoFar: 'Ship cook waiting at the Bristol docks.',
                  },
                ],
              },
            },
          ];
        }

        return [
          {
            id: 'ti-ch2-fixture',
            requestKey,
            response: {
              provider: 'fixture',
              model: 'fixture-v1',
              source: 'ai',
              speakerSuggestions: [],
              characterSuggestions: silver
                ? [
                    {
                      characterId: silver.id,
                      mainName: silver.mainName,
                      descriptionSoFar: 'One-legged ship cook hired at the Bristol docks.',
                    },
                  ]
                : [],
            },
          },
        ];
      };
    });

    await page.route('https://api.anthropic.com/v1/models', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [{ id: 'claude-sonnet-5-6', display_name: 'Claude Sonnet 5.6' }],
        }),
      });
    });

    await openEpubBuffer(page, createTreasureIslandEpub(), 'treasure-island-multi-ai.epub');

    // Enable AI with a synthetic placeholder key (intercepted offline by fixture hook)
    await openReadingSettings(page);
    await page.getByRole('tab', { name: 'AI' }).click();
    await page.locator('#ai-api-key-input').fill('example-key-multi-chapter-1234');
    await page.getByRole('button', { name: 'Save key' }).click();
    await page.locator('#ai-enabled-toggle').check();
    await closeReadingSettings(page);

    // Chapter 1: open Who's who -> AI note for Jim Hawkins shown, Chapter 2 spoiler blocked
    await toggleWhosWho(page);
    const aiStatus = page.locator('#whos-who-ai-status');
    await expect(aiStatus).toBeVisible();
    await expect(aiStatus).toHaveAttribute('role', 'status');
    await expect(aiStatus).toHaveAttribute('aria-live', 'polite');
    await expect(aiStatus).toHaveAttribute('aria-atomic', 'true');
    await expect(aiStatus).toContainText('AI on · 1 request');

    const whosWhoList = page.locator('#whos-who-list');
    await expect(whosWhoList).toContainText('Watches guests at the Benbow Inn with Billy Bones.');
    await expect(whosWhoList).not.toContainText('Long John Silver');

    // Go offline and advance to Chapter 2 -> Chapter 1 AI notes are kept & honest offline fallback is announced
    await context.setOffline(true);
    try {
      await page.locator('#next-section').click();
      await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
      await expect(aiStatus).toHaveAttribute('data-fallback', 'offline');
      await expect(aiStatus).toContainText('AI offline · Using built-in analysis · 1 request');
      await expect(aiStatus).toContainText('Earlier chapter AI notes kept.');
      await expect(whosWhoList).toContainText('Watches guests at the Benbow Inn with Billy Bones.');
      await expect(whosWhoList).toContainText('John Silver');
      await expect(page.locator('#error-region')).toHaveText('');

      // Check all 5 themes (light, sepia, dark, high-contrast, forced-colors) with zero axe violations
      await runThemeMatrixAxeSweep(page, testInfo, "Who's who AI offline fallback");

      // Check 200% zoom (640x360) for zero axe violations and no horizontal overflow on status callout
      await page.setViewportSize({ width: 640, height: 360 });
      if (!(await page.locator('#whos-who-panel').isVisible())) {
        await toggleWhosWho(page);
      }
      await expect(aiStatus).toBeVisible();
      const statusOverflow = await aiStatus.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
      expect(statusOverflow).toBe(false);
      await checkAccessibility(page, testInfo, {
        name: "whos-who AI offline fallback 200% zoom",
        viewport: { width: 640, height: 360 },
        colorScheme: 'light',
        forcedColors: 'none',
        reducedMotion: 'no-preference',
      });
    } finally {
      await context.setOffline(false);
    }

    // Back online at desktop size: navigate back to Chapter 1 (cached) and forward to Chapter 2 -> Chapter 1 not re-fetched, Chapter 2 fetched once
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.locator('#prev-section').click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    await expect(whosWhoList).toContainText('Watches guests at the Benbow Inn with Billy Bones.');
    await expect(whosWhoList).not.toContainText('John Silver');

    await page.locator('#next-section').click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    await expect(aiStatus).toContainText('AI on · 2 requests');
    await expect(aiStatus).not.toHaveAttribute('data-fallback', 'offline');
    await expect(whosWhoList).toContainText('Watches guests at the Benbow Inn with Billy Bones.');
    await expect(whosWhoList).toContainText('One-legged ship cook hired at the Bristol docks.');

    const capturedCount = await page.evaluate(
      () => ((window as unknown as { __kathaMultiChapterAiRequests?: unknown[] }).__kathaMultiChapterAiRequests ?? []).length,
    );
    expect(capturedCount).toBe(2);
    expect(offlineGuard.blockedUrls).toEqual([]);
  });

  test("Who's who map and family SVG pills scale with root font size without clipping at 100% and 200% text size", async ({
    page,
  }, testInfo) => {
    const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

    const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:77777777-8888-4999-8aaa-cccccccccccc</dc:identifier>
    <dc:title>The Vance Chronicle</dc:title>
    <dc:creator>Test Author</dc:creator>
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
        <li><a href="chapter1.xhtml">Chapter 1: The Vance Estate</a></li>
        <li><a href="chapter2.xhtml">Chapter 2: The Next Morning</a></li>
      </ol>
    </nav>
  </body>
</html>`;

    const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1: The Vance Estate</title></head>
  <body>
    <h1>Chapter 1: The Vance Estate</h1>
    <p>Clara Vance, Julian Vance, and Arthur Vance gathered in the library beside Thomas Reed and Helena Brooks.</p>
    <p>Julian Vance helped his mother, Clara Vance, arrange the correspondence on the table.</p>
    <p>Clara Vance greeted her husband, Arthur Vance, near the tall windows overlooking the garden.</p>
    <p>Thomas Reed stood beside Clara Vance and Helena Brooks while Julian Vance opened the ledger.</p>
    <p>Helena Brooks walked with Arthur Vance and Thomas Reed through the long hallway.</p>
    <p>"Read the second letter, Julian Vance," said Clara Vance.</p>
    <p>"At once, Clara Vance," replied Julian Vance.</p>
  </body>
</html>`;

    const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2: The Next Morning</title></head>
  <body>
    <h1>Chapter 2: The Next Morning</h1>
    <p>Sunlight spilled across the terrace as Clara Vance reviewed the ledger.</p>
  </body>
</html>`;

    const epubBuffer = buildZipBuffer([
      { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
      { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/chapter2.xhtml', data: ch2, method: ZIP_METHOD_DEFLATE },
    ]);

    const measurePillClipping = async (svgSelector: string) =>
      page.evaluate((selector) => {
        const svg = document.querySelector<SVGSVGElement>(selector);
        const viewBox = svg?.getAttribute('viewBox') ?? '';
        const pills = Array.from(
          document.querySelectorAll<HTMLElement>(
            `${selector} .whos-who-map-edge-label-pill, ${selector} .whos-who-map-node-pill, ${selector} .whos-who-family-svg-heading`,
          ),
        );
        const items = pills.map((pill) => {
          const span = pill.querySelector<HTMLElement>('span');
          return {
            className: pill.className,
            text: pill.textContent?.trim() ?? '',
            pillScrollWidth: pill.scrollWidth,
            pillClientWidth: pill.clientWidth,
            pillScrollHeight: pill.scrollHeight,
            pillClientHeight: pill.clientHeight,
            hasSpan: span !== null,
            spanScrollWidth: span ? span.scrollWidth : 0,
            spanClientWidth: span ? span.clientWidth : 0,
            spanScrollHeight: span ? span.scrollHeight : 0,
            spanClientHeight: span ? span.clientHeight : 0,
          };
        });
        return { viewBox, items };
      }, svgSelector);

    const assertNoPillClipping = (
      result: Awaited<ReturnType<typeof measurePillClipping>>,
      contextLabel: string,
    ) => {
      expect(result.items.length, `expected rendered SVG pills in ${contextLabel}`).toBeGreaterThan(0);
      for (const item of result.items) {
        expect(item.hasSpan, `expected inner span for "${item.text}" in ${contextLabel}`).toBe(true);
        expect(
          item.pillScrollWidth,
          `expected no horizontal pill overflow for "${item.text}" (${item.className}) in ${contextLabel}`,
        ).toBeLessThanOrEqual(item.pillClientWidth);
        expect(
          item.pillScrollHeight,
          `expected no vertical pill overflow for "${item.text}" (${item.className}) in ${contextLabel}`,
        ).toBeLessThanOrEqual(item.pillClientHeight);
        expect(
          item.spanScrollWidth,
          `expected no horizontal text clipping for "${item.text}" (${item.className}) in ${contextLabel}`,
        ).toBeLessThanOrEqual(item.spanClientWidth);
        expect(
          item.spanScrollHeight,
          `expected no vertical text clipping for "${item.text}" (${item.className}) in ${contextLabel}`,
        ).toBeLessThanOrEqual(item.spanClientHeight);
      }
    };

    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, epubBuffer, 'vance-chronicle-svg-scale.epub');
    await page.locator('#next-section').click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    await toggleWhosWho(page);
    await expect(page.locator('#whos-who-panel')).toBeVisible();

    // 100% text size: Map tab
    await page.locator('#whos-who-tab-map').click();
    await expect(page.locator('#whos-who-map-svg')).toBeVisible();
    const map100 = await measurePillClipping('#whos-who-map-svg');
    expect(map100.items.some((item) => item.className.includes('whos-who-map-edge-label-pill'))).toBe(true);
    expect(map100.items.some((item) => item.className.includes('whos-who-map-node-pill'))).toBe(true);
    assertNoPillClipping(map100, 'map at 100% text size');
    await runAxeScan(page, testInfo, "whos-who map SVG pills at 100% text size");

    // 100% text size: Family tab
    await page.locator('#whos-who-tab-family').click();
    await expect(page.locator('#whos-who-family-svg')).toBeVisible();
    const family100 = await measurePillClipping('#whos-who-family-svg');
    expect(family100.items.some((item) => item.className.includes('whos-who-family-svg-heading'))).toBe(true);
    expect(family100.items.some((item) => item.className.includes('whos-who-map-node-pill'))).toBe(true);
    assertNoPillClipping(family100, 'family at 100% text size');
    await runAxeScan(page, testInfo, "whos-who family SVG pills at 100% text size");

    const mapWidth100 = Number(map100.viewBox.split(' ')[2]);
    const familyWidth100 = Number(family100.viewBox.split(' ')[2]);

    // Dynamically apply html { font-size: 200% } while the panel is already open on the Family tab
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });

    // Family SVG must re-render automatically without reopening the panel
    await expect
      .poll(async () => {
        const vb = await page.locator('#whos-who-family-svg').getAttribute('viewBox');
        return Number((vb ?? '').split(' ')[2]);
      })
      .toBeGreaterThan(familyWidth100 * 1.8);

    const family200 = await measurePillClipping('#whos-who-family-svg');
    assertNoPillClipping(family200, 'family at 200% text size');

    // Expand viewport height so the 200%-scaled docked panel clears the bottom nav bar for axe contrast checks
    await page.setViewportSize({ width: 1280, height: 1200 });
    await runAxeScan(page, testInfo, "whos-who family SVG pills at 200% text size");

    // Switch to Map tab at 200% text size and verify scaled viewBox and zero clipping
    await page.locator('#whos-who-tab-map').click();
    await expect(page.locator('#whos-who-map-svg')).toBeVisible();
    await expect
      .poll(async () => {
        const vb = await page.locator('#whos-who-map-svg').getAttribute('viewBox');
        return Number((vb ?? '').split(' ')[2]);
      })
      .toBeGreaterThan(mapWidth100 * 1.8);

    const map200 = await measurePillClipping('#whos-who-map-svg');
    assertNoPillClipping(map200, 'map at 200% text size');
    await runAxeScan(page, testInfo, "whos-who map SVG pills at 200% text size");
  });

  test('toggles inline edit disclosure forms closed on second activation and keeps only one edit form open at a time', async ({
    page,
    offlineGuard,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.route('https://api.anthropic.com/v1/models', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [{ id: 'claude-sonnet-5-6', display_name: 'Claude Sonnet 5.6' }],
        }),
      });
    });

    await page.addInitScript(() => {
      (window as unknown as Record<string, unknown>).__KATHA_AI_TEST_FIXTURES__ = (
        request: {
          ruleBasedCharacters: Array<{ id: string; mainName: string }>;
        },
        requestKey: string,
      ) => {
        const bones = request.ruleBasedCharacters.find((c) => c.mainName.includes('Bones'));
        const characterSuggestions = bones
          ? [
              {
                characterId: bones.id,
                mainName: bones.mainName,
                descriptionSoFar: 'Arrived at the Benbow Inn with a heavy sea-chest.',
              },
              {
                characterId: 'ai-captain-bones',
                mainName: 'Captain Bones',
                splitFromCharacterId: bones.id,
                descriptionSoFar: 'Paces the parlor floor singing sea shanties.',
              },
            ]
          : [];
        return [
          {
            id: 'treasure-island-edit-toggle-fixture',
            requestKey,
            response: {
              provider: 'fixture',
              model: 'fixture-v1',
              source: 'ai',
              speakerSuggestions: [],
              characterSuggestions,
            },
          },
        ];
      };
    });

    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, createTreasureIslandEpub(), 'treasure-island-edit-toggle.epub');

    // Enable AI with offline recorded fixture so Captain Bones has both Edit name and Edit description buttons
    await openReadingSettings(page);
    await page.getByRole('tab', { name: 'AI' }).click();
    await page.locator('#ai-api-key-input').fill('example-key-fixture-offline-1234');
    await page.getByRole('button', { name: 'Save key' }).click();
    await page.locator('#ai-enabled-toggle').check();
    await expect(page.locator('#ai-enabled-toggle')).toBeChecked();
    await closeReadingSettings(page);

    await toggleWhosWho(page);
    const whosWhoList = page.locator('#whos-who-list');
    await expect(whosWhoList).toBeVisible();

    const editNameBtn = page.getByRole('button', { name: 'Edit name for Captain Bones' });
    const editDescBtn = page.getByRole('button', { name: 'Edit description for Captain Bones' });
    await expect(editNameBtn).toBeVisible();
    await expect(editDescBtn).toBeVisible();

    const renameFormId = await editNameBtn.getAttribute('aria-controls');
    const descFormId = await editDescBtn.getAttribute('aria-controls');
    expect(renameFormId).toBeTruthy();
    expect(descFormId).toBeTruthy();
    const renameForm = page.locator(`[id="${renameFormId!}"]`);
    const descForm = page.locator(`[id="${descFormId!}"]`);

    await expect(editNameBtn).toHaveAttribute('aria-expanded', 'false');
    await expect(renameForm).toBeHidden();

    // 1. Activate Edit name -> opens form; trigger validation error, then activate Edit name again -> collapses & clears error
    await editNameBtn.click();
    await expect(editNameBtn).toHaveAttribute('aria-expanded', 'true');
    await expect(renameForm).toBeVisible();

    const renameInput = page.getByRole('textbox', { name: 'Correct name for Captain Bones' });
    await expect(renameInput).toBeFocused();
    await renameInput.fill('   ');
    await renameForm.getByRole('button', { name: 'Save' }).click();
    const renameError = renameForm.locator('.whos-who-edit-error');
    await expect(renameError).toBeVisible();

    await editNameBtn.click();
    await expect(editNameBtn).toHaveAttribute('aria-expanded', 'false');
    await expect(renameForm).toBeHidden();
    await expect(renameError).toBeHidden();
    await expect(renameError).toHaveText('');
    await expect(renameForm.locator('input.whos-who-edit-input')).not.toHaveAttribute('aria-invalid', 'true');
    await expect(editNameBtn).toBeFocused();

    // 2. Open Edit name then Edit description -> closes rename form so only one Save and one Cancel button are visible
    await editNameBtn.click();
    await expect(editNameBtn).toHaveAttribute('aria-expanded', 'true');
    await expect(renameForm).toBeVisible();

    await editDescBtn.click();
    await expect(editDescBtn).toHaveAttribute('aria-expanded', 'true');
    await expect(descForm).toBeVisible();
    await expect(editNameBtn).toHaveAttribute('aria-expanded', 'false');
    await expect(renameForm).toBeHidden();
    await expect(whosWhoList.getByRole('button', { name: 'Save' })).toHaveCount(1);
    await expect(whosWhoList.getByRole('button', { name: 'Cancel' })).toHaveCount(1);

    // 3. Activate Edit description again -> collapses form and keeps focus on Edit description button
    await editDescBtn.click();
    await expect(editDescBtn).toHaveAttribute('aria-expanded', 'false');
    await expect(descForm).toBeHidden();
    await expect(editDescBtn).toBeFocused();
    await expect(whosWhoList.getByRole('button', { name: 'Save' })).toHaveCount(0);
    await expect(whosWhoList.getByRole('button', { name: 'Cancel' })).toHaveCount(0);

    expect(pageErrors).toEqual([]);
    expect(offlineGuard.blockedUrls).toEqual([]);
  });

  test('maintains >= 3:1 contrast on appearance link underlines across all themes, prefers-contrast, and forced-colors', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const parseCssColor = (cssColor: string): [number, number, number, number] => {
      const rgbMatch = cssColor.match(
        /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/,
      );
      if (rgbMatch) {
        return [
          Number(rgbMatch[1]),
          Number(rgbMatch[2]),
          Number(rgbMatch[3]),
          rgbMatch[4] === undefined ? 1 : Number(rgbMatch[4]),
        ];
      }
      const srgbMatch = cssColor.match(
        /color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)/,
      );
      if (srgbMatch) {
        return [
          Number(srgbMatch[1]) * 255,
          Number(srgbMatch[2]) * 255,
          Number(srgbMatch[3]) * 255,
          srgbMatch[4] === undefined ? 1 : Number(srgbMatch[4]),
        ];
      }
      throw new Error(`Unexpected CSS color string: ${cssColor}`);
    };

    const compositeOver = (
      fg: [number, number, number, number],
      bg: [number, number, number, number],
    ): [number, number, number] => {
      const a = fg[3];
      return [
        fg[0] * a + bg[0] * (1 - a),
        fg[1] * a + bg[1] * (1 - a),
        fg[2] * a + bg[2] * (1 - a),
      ];
    };

    const relativeLuminance = ([r, g, b]: [number, number, number]): number => {
      const toLinear = (c: number): number => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
    };

    const contrastRatio = (c1: [number, number, number], c2: [number, number, number]): number => {
      const l1 = relativeLuminance(c1);
      const l2 = relativeLuminance(c2);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, createTreasureIslandEpub(), 'treasure-island-underline-contrast.epub');

    // Click an inline character name so the panel opens with both an active (--accent-subtle) card
    // and inactive (--surface) cards containing .whos-who-appearance-link elements.
    const frame = getContentFrame(page);
    const jimButton = frame.locator('[data-katha-character-name="true"]', { hasText: 'Jim Hawkins' }).first();
    await expect(jimButton).toBeVisible({ timeout: 10_000 });
    await jimButton.click();

    await expect(page.locator('#whos-who-panel')).toBeVisible();
    await expect(page.locator('#whos-who-list li.whos-who-item.is-active .whos-who-appearance-link').first()).toBeVisible();
    await expect(
      page.locator('#whos-who-list li.whos-who-item:not(.is-active) .whos-who-appearance-link').first(),
    ).toBeVisible();

    const readAppearanceLinkColors = async () =>
      page.evaluate(() => {
        const measure = (selector: string) => {
          const item = document.querySelector<HTMLElement>(selector);
          const link = item?.querySelector<HTMLElement>('.whos-who-appearance-link');
          if (!item || !link) return null;
          const itemStyle = getComputedStyle(item);
          const linkStyle = getComputedStyle(link);
          return {
            bg: itemStyle.backgroundColor,
            color: linkStyle.color,
            decorationColor: linkStyle.textDecorationColor,
            decorationLine: linkStyle.textDecorationLine,
          };
        };
        return {
          defaultCard: measure('#whos-who-list li.whos-who-item:not(.is-active)'),
          activeCard: measure('#whos-who-list li.whos-who-item.is-active'),
        };
      });

    const modes: Array<{
      label: string;
      theme?: 'light' | 'sepia' | 'dark' | 'high-contrast';
      media: Parameters<Page['emulateMedia']>[0];
      requireOpaqueCurrentColor: boolean;
    }> = [
      {
        label: 'light',
        theme: 'light',
        media: { colorScheme: 'light', contrast: 'no-preference', forcedColors: 'none' },
        requireOpaqueCurrentColor: false,
      },
      {
        label: 'sepia',
        theme: 'sepia',
        media: { colorScheme: 'light', contrast: 'no-preference', forcedColors: 'none' },
        requireOpaqueCurrentColor: false,
      },
      {
        label: 'dark',
        theme: 'dark',
        media: { colorScheme: 'dark', contrast: 'no-preference', forcedColors: 'none' },
        requireOpaqueCurrentColor: false,
      },
      {
        label: 'high-contrast',
        theme: 'high-contrast',
        media: { colorScheme: 'dark', contrast: 'no-preference', forcedColors: 'none' },
        requireOpaqueCurrentColor: true,
      },
      {
        label: 'prefers-contrast: more (light)',
        theme: 'light',
        media: { colorScheme: 'light', contrast: 'more', forcedColors: 'none' },
        requireOpaqueCurrentColor: true,
      },
      {
        label: 'prefers-contrast: more (dark)',
        theme: 'dark',
        media: { colorScheme: 'dark', contrast: 'more', forcedColors: 'none' },
        requireOpaqueCurrentColor: true,
      },
    ];

    for (const mode of modes) {
      await page.emulateMedia(mode.media);
      await page.evaluate((theme) => {
        if (theme) {
          document.documentElement.dataset.theme = theme;
        } else {
          delete document.documentElement.dataset.theme;
        }
      }, mode.theme);

      const colors = await readAppearanceLinkColors();
      expect(colors.defaultCard, `missing default card link in ${mode.label}`).not.toBeNull();
      expect(colors.activeCard, `missing active card link in ${mode.label}`).not.toBeNull();

      for (const [cardKind, sample] of [
        ['defaultCard', colors.defaultCard!],
        ['activeCard', colors.activeCard!],
      ] as const) {
        expect(sample.decorationLine, `${mode.label} ${cardKind} underline`).toContain('underline');
        const bgRgba = parseCssColor(sample.bg);
        const decoRgba = parseCssColor(sample.decorationColor);
        const textRgba = parseCssColor(sample.color);

        if (mode.requireOpaqueCurrentColor) {
          expect(
            decoRgba[3],
            `${mode.label} ${cardKind} should use opaque currentColor underline (got ${sample.decorationColor})`,
          ).toBeCloseTo(1, 3);
          expect(sample.decorationColor, `${mode.label} ${cardKind} decorationColor should match color`).toBe(
            sample.color,
          );
        }

        const compositedUnderline = compositeOver(decoRgba, bgRgba);
        const ratio = contrastRatio(compositedUnderline, [bgRgba[0], bgRgba[1], bgRgba[2]]);
        expect(
          ratio,
          `${mode.label} ${cardKind} underline contrast (${sample.decorationColor} over ${sample.bg}, text ${textRgba.join(',')})`,
        ).toBeGreaterThanOrEqual(3.0);
      }
    }

    // Verify forced-colors: active preserves opaque LinkText / CanvasText underline matching link color
    await page.emulateMedia({ colorScheme: 'light', contrast: 'no-preference', forcedColors: 'active' });
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'light';
    });
    const forcedColors = await readAppearanceLinkColors();
    expect(forcedColors.defaultCard).not.toBeNull();
    expect(forcedColors.activeCard).not.toBeNull();
    for (const [cardKind, sample] of [
      ['defaultCard', forcedColors.defaultCard!],
      ['activeCard', forcedColors.activeCard!],
    ] as const) {
      expect(sample.decorationLine, `forced-colors ${cardKind} underline`).toContain('underline');
      const decoRgba = parseCssColor(sample.decorationColor);
      expect(decoRgba[3], `forced-colors ${cardKind} underline opacity`).toBeCloseTo(1, 3);
      expect(sample.decorationColor, `forced-colors ${cardKind} underline matches LinkText/CanvasText`).toBe(
        sample.color,
      );
    }

    expect(pageErrors).toEqual([]);
  });
});
