import type { Frame, Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { A11Y_MODES, checkAccessibility } from './a11y';
import { expect, test } from './fixtures';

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
        <li><a href="chapter1.xhtml">Chapter 1: At the Admiral Benbow</a></li>
        <li><a href="chapter2.xhtml">Chapter 2: At the Bristol Docks</a></li>
      </ol>
    </nav>
  </body>
</html>`;

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1: At the Admiral Benbow</title></head>
  <body>
    <h1>Chapter 1: At the Admiral Benbow</h1>
    <p>Jim Hawkins kept watch by the hearth of the Admiral Benbow inn when Billy Bones arrived with his heavy sea-chest.</p>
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
    const bonesItem = whosWhoList.locator('li', { hasText: 'Billy Bones' });
    await expect(bonesItem).toContainText('Other names:');
    await expect(bonesItem).toContainText('Captain Bones');
    await expect(bonesItem.locator('a[data-appearance="first"]')).toContainText(
      'Chapter 1: At the Admiral Benbow',
    );
    await expect(bonesItem.locator('a[data-appearance="last"]')).toContainText(
      'Chapter 1: At the Admiral Benbow',
    );

    // Advance to Chapter 2
    await page.locator('#next-section').click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');

    // Chapter 2 characters now appear, and Jim Hawkins's last appearance updates to Chapter 2
    await expect(whosWhoList).toContainText('Silver');
    await expect(whosWhoList).toContainText('Trelawney');
    const jimItemCh2 = whosWhoList.locator('li', { hasText: 'Jim Hawkins' });
    await expect(jimItemCh2.locator('a[data-appearance="first"]')).toContainText(
      'Chapter 1: At the Admiral Benbow',
    );
    await expect(jimItemCh2.locator('a[data-appearance="last"]')).toContainText(
      'Chapter 2: At the Bristol Docks',
    );

    // Click Jim Hawkins's First appearance link -> navigates back to Chapter 1
    await jimItemCh2.locator('a[data-appearance="first"]').click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    await expect(page.locator('#status-region')).toContainText(
      'Moved to first appearance of Jim Hawkins in Chapter 1: At the Admiral Benbow',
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
      await page.locator('#whos-who-toggle').click();
      await expect(page.locator('#whos-who-panel')).toBeVisible();
      await expect(page.locator('#whos-who-list li')).not.toHaveCount(0);

      await page.mouse.click(0, 0);
      await checkAccessibility(page, testInfo, mode);
    });
  }

  for (const theme of ['light', 'sepia', 'dark', 'high-contrast'] as const) {
    test(`passes axe-core checks with Who's who panel open in ${theme} theme`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width: 1280, height: 720 });
      await openEpubBuffer(page, createTreasureIslandEpub(), `treasure-island-theme-${theme}.epub`);

      await page.locator('#typography-toggle').click();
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
    });
  }
});
