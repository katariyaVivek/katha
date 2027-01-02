import type { Page } from '@playwright/test';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { A11Y_MODES, checkAccessibility } from './a11y';
import { expect, test } from './fixtures';
import { openNotesTab, openReadingSettings, selectReadingLayout } from './toolbar-helpers';

function createHighlightableEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:cccccccc-dddd-4eee-8fff-111111111111</dc:identifier>
    <dc:title>Moby-Dick Highlights</dc:title>
    <dc:creator>Herman Melville</dc:creator>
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
        <li><a href="chapter1.xhtml">Chapter 1: Loomings</a></li>
        <li><a href="chapter2.xhtml">Chapter 2: The Spouter-Inn</a></li>
      </ol>
    </nav>
  </body>
</html>`;

  const fillerParagraphs = Array.from(
    { length: 12 },
    (_, i) =>
      `<p>Passage ${i + 1} along the wharves of the Manhattoes, where mortal men stand fixed in ocean reveries gazing seaward past the ships from China.</p>`,
  ).join('\n');

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1: Loomings</title></head>
  <body>
    <h1>Chapter 1: Loomings</h1>
    <p id="opening">Call me Ishmael. Some years ago—never mind how long precisely—having little or no money in my purse, I thought I would sail about a little and see the watery part of the world.</p>
    ${fillerParagraphs}
    <p>Circumambulate the city of a dreamy Sabbath afternoon. Posted like silent sentinels all around the town, stand thousands upon thousands of mortal men fixed in ocean reveries.</p>
  </body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2: The Spouter-Inn</title></head>
  <body>
    <h1>Chapter 2: The Spouter-Inn</h1>
    <p id="ch2-opening">Entering that gable-ended Spouter-Inn, you found yourself in a wide, low, straggling entry with old-fashioned wainscots. It was a boggy, soggy, squitchy picture truly, enough to drive a nervous man distracted.</p>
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

async function countStoredHighlightsInIdb(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('katha-library');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      const tx = db.transaction('highlights', 'readonly');
      const count = await new Promise<number>((resolve, reject) => {
        const req = tx.objectStore('highlights').count();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      return count;
    } finally {
      db.close();
    }
  });
}

async function selectTextInContentFrame(page: Page, selector: string, startOffset: number, endOffset: number): Promise<void> {
  const contentFrame = page.frames().find((frame) => frame !== page.mainFrame());
  expect(contentFrame).toBeTruthy();
  await contentFrame!.evaluate(
    ({ sel, start, end }) => {
      const el = document.querySelector(sel);
      if (!el || !el.firstChild) {
        throw new Error(`Missing text node in ${sel}`);
      }
      const textNode = el.firstChild;
      const range = document.createRange();
      range.setStart(textNode, start);
      range.setEnd(textNode, end);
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

async function inspectHighlightOverlays(page: Page): Promise<
  Array<{
    readonly hasNote: boolean;
    readonly fillCount: number;
    readonly underlineCount: number;
    readonly noteMarkerCount: number;
    readonly dashedUnderline: boolean;
  }>
> {
  return page.evaluate(() => {
    const results: Array<{
      hasNote: boolean;
      fillCount: number;
      underlineCount: number;
      noteMarkerCount: number;
      dashedUnderline: boolean;
    }> = [];

    const paginator = document.querySelector('foliate-paginator') as
      | (Element & { getContents?: () => Array<{ overlayer?: { element?: Element } }> })
      | null;
    const contents = paginator?.getContents?.() ?? [];
    for (const item of contents) {
      const svg = item?.overlayer?.element;
      if (!svg) continue;
      const groups = svg.querySelectorAll('g[data-katha-highlight-id]');
      for (const group of groups) {
        const fills = group.querySelectorAll('[data-katha-highlight-part="fill"]');
        const underlines = group.querySelectorAll('[data-katha-highlight-part="underline"]');
        const markers = group.querySelectorAll('[data-katha-highlight-part="note-marker"]');
        const dashedUnderline = Array.from(underlines).some(
          (el) => (el.getAttribute('stroke-dasharray') ?? '').trim().length > 0,
        );
        results.push({
          hasNote: group.getAttribute('data-has-note') === 'true',
          fillCount: fills.length,
          underlineCount: underlines.length,
          noteMarkerCount: markers.length,
          dashedUnderline,
        });
      }
    }
    return results;
  });
}

test.describe('CFI-anchored highlights, notes, and IndexedDB v4 persistence', () => {
  test('supports pointer selection, keyboard sentence selection, editing, jumping, removal, and screen-reader announcements', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, createHighlightableEpub(), 'moby-highlights.epub');

    const notesToggle = page.locator('#notes-toggle');
    const notesPanel = page.locator('#notes-panel');
    const selectionBar = page.locator('#highlight-selection-bar');
    const statusRegion = page.locator('#status-region');

    await expect(notesToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(notesPanel).toBeHidden();
    await expect(selectionBar).toBeHidden();

    // 1. Pointer text selection in Chapter 1 -> quick highlight (no note)
    await selectTextInContentFrame(page, '#opening', 0, 16);
    await expect(selectionBar).toBeVisible();
    await expect(selectionBar).toContainText('Call me Ishmael.');

    await page.locator('#highlight-selection-save').click();
    await expect(statusRegion).toContainText('Added highlight in Chapter 1: Loomings.');
    await expect.poll(() => countStoredHighlightsInIdb(page)).toBe(1);

    // Verify rendered SVG overlay uses more than color alone (fill + underline)
    await expect
      .poll(async () => {
        const overlays = await inspectHighlightOverlays(page);
        return overlays.length === 1 && overlays[0]!.fillCount > 0 && overlays[0]!.underlineCount > 0;
      })
      .toBe(true);

    // 2. Navigate to Chapter 2 and create a highlight with note purely from the keyboard
    await page.locator('#next-section').click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');

    // Open #notes-panel (Highlights tab) via Alt+Shift+H (which also selects the current sentence if none selected)
    await page.keyboard.press('Alt+Shift+h');
    await expect(notesPanel).toBeVisible();
    await expect(notesToggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('#notes-tab-highlights')).toHaveAttribute('aria-selected', 'true');

    // Expand selection to include the next sentence via keyboard composer button
    await page.locator('#highlight-select-expand').click();
    await expect(page.locator('#highlight-selection-preview')).toContainText('Spouter-Inn');

    // Add a note and save
    await page.locator('#highlight-note-input').fill('Atmospheric tavern opening');
    await page.locator('#highlight-save-button').click();
    await expect(statusRegion).toContainText('Added highlight with note in Chapter 2: The Spouter-Inn.');
    await expect.poll(() => countStoredHighlightsInIdb(page)).toBe(2);

    // Verify noted highlight renders fill + dashed underline + note marker
    await expect
      .poll(async () => {
        const overlays = await inspectHighlightOverlays(page);
        const noted = overlays.find((item) => item.hasNote);
        return (
          noted !== undefined &&
          noted.fillCount > 0 &&
          noted.underlineCount > 0 &&
          noted.dashedUnderline &&
          noted.noteMarkerCount > 0
        );
      })
      .toBe(true);

    // Verify both highlights appear in #highlights-list in reading order
    const items = page.locator('#highlights-list .highlight-item');
    await expect(items).toHaveCount(2);
    await expect(page.locator('#highlights-count')).toHaveText('2 highlights');
    await expect(items.nth(0)).toContainText('Chapter 1: Loomings');
    await expect(items.nth(0)).toContainText('Call me Ishmael.');
    await expect(items.nth(1)).toContainText('Chapter 2: The Spouter-Inn');
    await expect(items.nth(1)).toContainText('Atmospheric tavern opening');

    // 3. Edit note on first highlight; Escape cancels edit without closing panel
    await items.nth(0).locator('.highlight-edit-button').click();
    const editTextarea = items.nth(0).locator('.highlight-edit-textarea');
    await expect(editTextarea).toBeVisible();
    await expect(editTextarea).toBeFocused();
    await editTextarea.fill('Temporary draft');
    await page.keyboard.press('Escape');
    await expect(notesPanel).toBeVisible();
    await expect(editTextarea).toBeHidden();
    await expect(items.nth(0).locator('.highlight-edit-button')).toBeFocused();

    // Re-open edit form and save the note
    await items.nth(0).locator('.highlight-edit-button').click();
    await items.nth(0).locator('.highlight-edit-textarea').fill('Iconic opening sentence');
    await items.nth(0).locator('.highlight-edit-save').click();
    await expect(statusRegion).toContainText('Saved note on highlight in Chapter 1: Loomings.');
    await expect(items.nth(0)).toContainText('Iconic opening sentence');

    // 4. Jump to Chapter 1 highlight
    await items.nth(0).locator('.highlight-jump-button').click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    await expect(statusRegion).toContainText('Moved to highlight in Chapter 1: Loomings, Section 1 of 2.');

    // 5. Remove first highlight; focus moves to remaining highlight
    await items.nth(0).locator('.highlight-remove-button').click();
    await expect(items).toHaveCount(1);
    await expect(page.locator('#highlights-count')).toHaveText('1 highlight');
    await expect(items.nth(0).locator('.highlight-jump-button')).toBeFocused();
    await expect(statusRegion).toContainText('Removed highlight in Chapter 1: Loomings.');

    // Remove last highlight; focus moves to #notes-heading
    await items.nth(0).locator('.highlight-remove-button').click();
    await expect(items).toHaveCount(0);
    await expect(page.locator('#highlights-empty')).toBeVisible();
    await expect(page.locator('#notes-heading')).toBeFocused();

    // Escape closes #notes-panel and returns focus to #notes-toggle
    await page.keyboard.press('Escape');
    await expect(notesPanel).toBeHidden();
    await expect(notesToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(notesToggle).toBeFocused();

    expect(pageErrors).toEqual([]);
  });

  test('preserves CFI-anchored highlights across typography, theme, layout changes, reload, and book-removal Undo', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, createHighlightableEpub(), 'moby-highlights-persist.epub');

    // Add a highlight with note in Chapter 1 via pointer selection + note composer
    await selectTextInContentFrame(page, '#opening', 0, 16);
    await page.locator('#highlight-selection-note').click();
    await expect(page.locator('#notes-panel')).toBeVisible();
    await page.locator('#highlight-note-input').fill('Persists across layout changes');
    await page.locator('#highlight-save-button').click();
    await expect.poll(() => countStoredHighlightsInIdb(page)).toBe(1);

    // Add a keyboard-only quick highlight in Chapter 2 via Alt+H
    await page.locator('#next-section').click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');
    await page.keyboard.press('Alt+h');
    await expect.poll(() => countStoredHighlightsInIdb(page)).toBe(2);

    // Change font family, font size, theme, and layout
    await openReadingSettings(page);
    await page.locator('#typography-font').selectOption('sans-serif');
    await page.locator('#typography-font-size-increase').click();
    await page.locator('#typography-theme').selectOption('dark');
    await selectReadingLayout(page, 'paginated');

    // Jump back to Chapter 1 highlight in paginated mode and confirm overlay re-renders
    await openNotesTab(page, 'highlights');
    const items = page.locator('#highlights-list .highlight-item');
    await expect(items).toHaveCount(2);
    await items.nth(0).locator('.highlight-jump-button').click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    await expect
      .poll(async () => {
        const overlays = await inspectHighlightOverlays(page);
        return overlays.some((item) => item.hasNote && item.fillCount > 0 && item.underlineCount > 0);
      })
      .toBe(true);

    // Full reload: verify highlights & notes persist and re-render from IndexedDB
    await page.reload();
    await expect(page.locator('#reader-view')).toBeVisible();
    await openNotesTab(page, 'highlights');
    await expect(page.locator('#highlights-list .highlight-item')).toHaveCount(2);
    await expect(page.locator('#highlights-list .highlight-item').nth(0)).toContainText('Persists across layout changes');
    await expect
      .poll(async () => {
        const overlays = await inspectHighlightOverlays(page);
        return overlays.some((item) => item.hasNote && item.fillCount > 0 && item.underlineCount > 0);
      })
      .toBe(true);

    // Return to library, remove the book, verify IndexedDB highlights cascade-deleted
    await page.locator('#back-to-library').click();
    await expect(page.locator('#library-view')).toBeVisible();
    await page.locator('.book-item button', { hasText: 'Remove' }).first().click();
    await expect.poll(() => countStoredHighlightsInIdb(page)).toBe(0);

    // Click Undo and verify book + its 2 highlights are restored
    await page.locator('#undo-remove-button').click();
    await expect.poll(() => countStoredHighlightsInIdb(page)).toBe(2);

    // Re-open restored book and confirm highlights list is intact
    await page.locator('.book-item button', { hasText: 'Read' }).first().click();
    await expect(page.locator('#reader-view')).toBeVisible();
    await openNotesTab(page, 'highlights');
    await expect(page.locator('#highlights-list .highlight-item')).toHaveCount(2);

    expect(pageErrors).toEqual([]);
  });

  test('closes highlights panel automatically on narrow viewports after jumping', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openEpubBuffer(page, createHighlightableEpub(), 'moby-highlights-narrow.epub');

    await page.keyboard.press('Alt+h');
    await expect.poll(() => countStoredHighlightsInIdb(page)).toBe(1);

    await page.locator('#next-section').click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 2 of 2');

    await openNotesTab(page, 'highlights');
    await expect(page.locator('#notes-panel')).toBeVisible();

    await page.locator('#highlights-list .highlight-jump-button').first().click();
    await expect(page.locator('#section-indicator')).toHaveText('Section 1 of 2');
    await expect(page.locator('#notes-panel')).toBeHidden();
  });

  for (const mode of A11Y_MODES) {
    test(`passes accessibility checks with highlights panel open in ${mode.name}`, async ({ page }, testInfo) => {
      await page.setViewportSize(mode.viewport);
      await page.emulateMedia({
        colorScheme: mode.colorScheme,
        forcedColors: mode.forcedColors,
        reducedMotion: mode.reducedMotion,
      });

      await openEpubBuffer(page, createHighlightableEpub(), 'moby-highlights-a11y.epub');
      await page.keyboard.press('Alt+h');
      await expect.poll(() => countStoredHighlightsInIdb(page)).toBe(1);

      await openNotesTab(page, 'highlights');
      await expect(page.locator('#highlights-list .highlight-item')).toHaveCount(1);

      await page.mouse.click(0, 0);
      await checkAccessibility(page, testInfo, mode);
    });
  }

  for (const theme of ['light', 'sepia', 'dark', 'high-contrast'] as const) {
    test(`passes axe-core checks with highlights panel and note editor open in ${theme} theme`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width: 1280, height: 720 });
      await openEpubBuffer(page, createHighlightableEpub(), `moby-highlights-${theme}.epub`);

      await openReadingSettings(page);
      await page.locator('#typography-theme').selectOption(theme);

      await page.keyboard.press('Alt+h');
      await expect.poll(() => countStoredHighlightsInIdb(page)).toBe(1);

      await openNotesTab(page, 'highlights');
      const item = page.locator('#highlights-list .highlight-item').first();
      await expect(item).toBeVisible();
      await item.locator('.highlight-edit-button').click();
      await expect(item.locator('.highlight-edit-textarea')).toBeVisible();

      await page.mouse.click(0, 0);
      await checkAccessibility(page, testInfo, {
        name: `highlights ${theme} theme note editor`,
        viewport: { width: 1280, height: 720 },
        colorScheme: theme === 'dark' || theme === 'high-contrast' ? 'dark' : 'light',
        forcedColors: 'none',
        reducedMotion: 'no-preference',
      });
    });
  }

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`uses system colors with >= 3:1 stroke contrast against Canvas in forced-colors ${colorScheme} mode`, async ({
      page,
    }) => {
      const parseRgb = (rgb: string): [number, number, number] => {
        const match = rgb.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i);
        if (!match) {
          throw new Error(`Expected rgb() color, got: ${rgb}`);
        }
        return [Number(match[1]), Number(match[2]), Number(match[3])];
      };
      const luminance = ([r, g, b]: [number, number, number]): number => {
        const linearize = (channel: number): number => {
          const s = channel / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
      };
      const contrastRatio = (c1: [number, number, number], c2: [number, number, number]): number => {
        const l1 = luminance(c1);
        const l2 = luminance(c2);
        const lighter = Math.max(l1, l2);
        const darker = Math.min(l1, l2);
        return (lighter + 0.05) / (darker + 0.05);
      };

      const readOverlayColors = () =>
        page.evaluate(() => {
          const canvasProbe = document.createElement('div');
          canvasProbe.style.backgroundColor = 'Canvas';
          document.body.appendChild(canvasProbe);
          const canvasBg = getComputedStyle(canvasProbe).backgroundColor;
          canvasProbe.remove();

          const paginator = document.querySelector('foliate-paginator') as
            | (Element & { getContents?: () => Array<{ overlayer?: { element?: Element } }> })
            | null;
          const contents = paginator?.getContents?.() ?? [];
          let saved: {
            forcedColorAdjust: string;
            fillAttr: string | null;
            strokeAttr: string | null;
            computedStroke: string;
          } | null = null;
          let preview: {
            forcedColorAdjust: string;
            fillAttr: string | null;
            strokeAttr: string | null;
            computedStroke: string;
          } | null = null;

          for (const item of contents) {
            const svg = item?.overlayer?.element;
            if (!svg) continue;
            const group = svg.querySelector('g[data-katha-highlight-id]');
            if (group) {
              const fill = group.querySelector('[data-katha-highlight-part="fill"]');
              const underline = group.querySelector('[data-katha-highlight-part="underline"]');
              if (fill && underline) {
                saved = {
                  forcedColorAdjust: getComputedStyle(group).forcedColorAdjust,
                  fillAttr: fill.getAttribute('fill'),
                  strokeAttr: underline.getAttribute('stroke'),
                  computedStroke: getComputedStyle(underline).stroke,
                };
              }
            }
            const previewGroup = svg.querySelector('g[data-katha-highlight-preview="true"]');
            if (previewGroup) {
              const rect = previewGroup.querySelector('rect');
              if (rect) {
                preview = {
                  forcedColorAdjust: getComputedStyle(previewGroup).forcedColorAdjust,
                  fillAttr: rect.getAttribute('fill'),
                  strokeAttr: rect.getAttribute('stroke'),
                  computedStroke: getComputedStyle(rect).stroke,
                };
              }
            }
          }

          return { canvasBg, saved, preview };
        });

      await page.setViewportSize({ width: 1280, height: 720 });
      await page.emulateMedia({ colorScheme, forcedColors: 'active' });
      await openEpubBuffer(page, createHighlightableEpub(), `moby-highlights-forced-${colorScheme}.epub`);

      // Select high-contrast theme explicitly to verify forced-colors overrides hex strokes
      await openReadingSettings(page);
      await page.locator('#typography-theme').selectOption('high-contrast');

      // Save a highlight and also create an active sentence selection preview
      await page.keyboard.press('Alt+h');
      await expect.poll(() => countStoredHighlightsInIdb(page)).toBe(1);

      await page.keyboard.press('Alt+Shift+h');
      await expect(page.locator('#notes-panel')).toBeVisible();
      await page.locator('#highlight-select-next').click();

      await expect
        .poll(async () => {
          const snapshot = await readOverlayColors();
          return Boolean(snapshot.saved && snapshot.preview);
        })
        .toBe(true);

      const activeSnapshot = await readOverlayColors();
      const canvasRgb = parseRgb(activeSnapshot.canvasBg);

      expect(activeSnapshot.saved).not.toBeNull();
      expect(activeSnapshot.saved!.forcedColorAdjust).toBe('auto');
      expect(activeSnapshot.saved!.fillAttr).toBe('Highlight');
      expect(activeSnapshot.saved!.strokeAttr).toBe('CanvasText');
      expect(contrastRatio(parseRgb(activeSnapshot.saved!.computedStroke), canvasRgb)).toBeGreaterThanOrEqual(3);

      expect(activeSnapshot.preview).not.toBeNull();
      expect(activeSnapshot.preview!.forcedColorAdjust).toBe('auto');
      expect(activeSnapshot.preview!.fillAttr).toBe('Highlight');
      expect(activeSnapshot.preview!.strokeAttr).toBe('Highlight');
      expect(contrastRatio(parseRgb(activeSnapshot.preview!.computedStroke), canvasRgb)).toBeGreaterThanOrEqual(3);

      // Toggle forced-colors off and confirm controller redraws back to high-contrast hex strokes
      await page.emulateMedia({ colorScheme, forcedColors: 'none' });
      await expect
        .poll(async () => (await readOverlayColors()).saved?.strokeAttr)
        .toBe('#ffffff');

      // Toggle forced-colors back on and confirm controller redraws back to system colors
      await page.emulateMedia({ colorScheme, forcedColors: 'active' });
      await expect
        .poll(async () => (await readOverlayColors()).saved?.strokeAttr)
        .toBe('CanvasText');
    });
  }

  test('preserves >= 7:1 contrast for unvisited and visited links under saved highlights in high-contrast theme', async ({
    page,
  }) => {
    const parseRgb = (rgb: string): [number, number, number] => {
      const match = rgb.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i);
      if (!match) {
        throw new Error(`Expected rgb() color, got: ${rgb}`);
      }
      return [Number(match[1]), Number(match[2]), Number(match[3])];
    };
    const blend = (
      top: [number, number, number],
      bottom: [number, number, number],
      alpha: number,
    ): [number, number, number] => [
      top[0] * alpha + bottom[0] * (1 - alpha),
      top[1] * alpha + bottom[1] * (1 - alpha),
      top[2] * alpha + bottom[2] * (1 - alpha),
    ];
    const luminance = ([r, g, b]: [number, number, number]): number => {
      const linearize = (channel: number): number => {
        const s = channel / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
    };
    const contrastRatio = (c1: [number, number, number], c2: [number, number, number]): number => {
      const l1 = luminance(c1);
      const l2 = luminance(c2);
      const lighter = Math.max(l1, l2);
      const darker = Math.min(l1, l2);
      return (lighter + 0.05) / (darker + 0.05);
    };

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.emulateMedia({ colorScheme: 'dark', forcedColors: 'none' });
    await openEpubBuffer(page, createHighlightableEpub(), 'moby-highlights-high-contrast-links.epub');

    await openReadingSettings(page);
    await page.locator('#typography-theme').selectOption('high-contrast');

    await page.keyboard.press('Alt+h');
    await expect.poll(() => countStoredHighlightsInIdb(page)).toBe(1);

    const overlayStyle = await page.evaluate(() => {
      const paginator = document.querySelector('foliate-paginator') as
        | (Element & { getContents?: () => Array<{ doc?: Document; overlayer?: { element?: Element } }> })
        | null;
      const contents = paginator?.getContents?.() ?? [];
      for (const item of contents) {
        const svg = item?.overlayer?.element;
        if (!svg) continue;
        const fill = svg.querySelector('g[data-katha-highlight-id] [data-katha-highlight-part="fill"]');
        const underline = svg.querySelector('g[data-katha-highlight-id] [data-katha-highlight-part="underline"]');
        if (fill && underline && item.doc?.body) {
          return {
            bodyBg: getComputedStyle(item.doc.body).backgroundColor,
            fillColor: getComputedStyle(fill).fill,
            fillOpacity: Number.parseFloat(getComputedStyle(fill).fillOpacity),
            underlineStroke: getComputedStyle(underline).stroke,
          };
        }
      }
      return null;
    });

    expect(overlayStyle).not.toBeNull();
    expect(overlayStyle!.fillOpacity).toBeCloseTo(0.18, 2);

    const bgRgb = parseRgb(overlayStyle!.bodyBg);
    const fillRgb = parseRgb(overlayStyle!.fillColor);
    const underlineRgb = parseRgb(overlayStyle!.underlineStroke);
    const blendedBg = blend(fillRgb, bgRgb, overlayStyle!.fillOpacity);

    const unvisitedLinkRgb: [number, number, number] = [0x9c, 0xc2, 0xff]; // #9cc2ff
    const visitedLinkRgb: [number, number, number] = [0xd0, 0xb3, 0xff]; // #d0b3ff

    for (const linkRgb of [unvisitedLinkRgb, visitedLinkRgb]) {
      expect(contrastRatio(linkRgb, blendedBg)).toBeGreaterThanOrEqual(7);
      const overlaidLink = blend(fillRgb, linkRgb, overlayStyle!.fillOpacity);
      expect(contrastRatio(overlaidLink, blendedBg)).toBeGreaterThanOrEqual(7);
    }
    expect(contrastRatio(underlineRgb, bgRgb)).toBeCloseTo(21, 1);
  });

  test('restores keyboard focus after clearing selection, saving highlight, and saving inline note in highlights panel', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, createHighlightableEpub(), 'moby-highlights-focus-panel.epub');

    await page.keyboard.press('Alt+Shift+h');
    await expect(page.locator('#notes-panel')).toBeVisible();

    // 1. Select a sentence, focus Clear selection, and activate with Enter -> focus moves to #highlight-select-current
    await page.locator('#highlight-select-current').click();
    const clearSelectionBtn = page.locator('#highlight-clear-selection');
    await expect(clearSelectionBtn).toBeVisible();
    await clearSelectionBtn.focus();
    await page.keyboard.press('Enter');
    await expect(clearSelectionBtn).toBeHidden();
    await expect(page.locator('#highlight-select-current')).toBeFocused();

    // 2. Select a sentence, focus Save highlight, and activate with Enter -> focus moves to new row's jump button
    await page.locator('#highlight-select-current').click();
    const saveBtn = page.locator('#highlight-save-button');
    await expect(saveBtn).toBeEnabled();
    await saveBtn.focus();
    await page.keyboard.press('Enter');
    const firstRow = page.locator('#highlights-list .highlight-item').first();
    await expect(firstRow).toBeVisible();
    await expect(firstRow.locator('.highlight-jump-button')).toBeFocused();

    // 3. Edit inline note, focus Save note, and activate with Enter -> focus returns to row's Edit note button
    await firstRow.locator('.highlight-edit-button').click();
    const editTextarea = firstRow.locator('.highlight-edit-textarea');
    await expect(editTextarea).toBeFocused();
    await editTextarea.fill('Keyboard focus preserved');
    const saveNoteBtn = firstRow.locator('.highlight-edit-save');
    await saveNoteBtn.focus();
    await page.keyboard.press('Enter');
    await expect(firstRow).toContainText('Keyboard focus preserved');
    await expect(firstRow.locator('.highlight-edit-button')).toBeFocused();

    expect(pageErrors).toEqual([]);
  });

  test('restores keyboard focus after selection bar actions and Alt+Shift+H close', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, createHighlightableEpub(), 'moby-highlights-focus-bar.epub');

    const selectionBar = page.locator('#highlight-selection-bar');
    const viewport = page.locator('#reader-viewport');
    const notesPanel = page.locator('#notes-panel');
    const notesToggle = page.locator('#notes-toggle');

    // 1. Selection bar Dismiss -> hides bar and restores focus to #reader-viewport
    await selectTextInContentFrame(page, '#opening', 0, 16);
    await expect(selectionBar).toBeVisible();
    const dismissBtn = page.locator('#highlight-selection-dismiss');
    await dismissBtn.focus();
    await page.keyboard.press('Enter');
    await expect(selectionBar).toBeHidden();
    await expect(viewport).toBeFocused();

    // 2. Selection bar Highlight -> saves highlight, hides bar, and restores focus to #reader-viewport
    await selectTextInContentFrame(page, '#opening', 0, 16);
    await expect(selectionBar).toBeVisible();
    const quickSaveBtn = page.locator('#highlight-selection-save');
    await quickSaveBtn.focus();
    await page.keyboard.press('Enter');
    await expect(selectionBar).toBeHidden();
    await expect(viewport).toBeFocused();
    await expect.poll(() => countStoredHighlightsInIdb(page)).toBe(1);

    // 3. Selection bar Add note -> opens Notes panel (Highlights tab, hiding redundant selection bar) and focuses #highlight-note-input
    await selectTextInContentFrame(page, '#opening', 0, 16);
    await expect(selectionBar).toBeVisible();
    const addNoteBtn = page.locator('#highlight-selection-note');
    await addNoteBtn.focus();
    await page.keyboard.press('Enter');
    await expect(notesPanel).toBeVisible();
    await expect(selectionBar).toBeHidden();
    await expect(page.locator('#highlight-clear-selection')).toBeVisible();
    await expect(page.locator('#highlight-note-input')).toBeFocused();

    // Close panel via Alt+Shift+H -> focus returns to #notes-toggle and selection bar is restored
    await page.locator('#notes-heading').focus();
    await page.keyboard.press('Alt+Shift+h');
    await expect(notesPanel).toBeHidden();
    await expect(selectionBar).toBeVisible();
    await expect(notesToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(notesToggle).toBeFocused();

    expect(pageErrors).toEqual([]);
  });

  test('layers Escape to cancel inline note edit, then clear selection bar, then close highlights panel', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, createHighlightableEpub(), 'moby-highlights-escape-order.epub');

    const notesPanel = page.locator('#notes-panel');
    const notesToggle = page.locator('#notes-toggle');
    const selectionBar = page.locator('#highlight-selection-bar');
    const clearSelectionBtn = page.locator('#highlight-clear-selection');

    // Create a saved highlight first
    await page.keyboard.press('Alt+h');
    await expect.poll(() => countStoredHighlightsInIdb(page)).toBe(1);

    // Open Notes panel (Highlights tab), create an active selection (kept in panel while selection bar stays hidden), and open inline note editor
    await page.keyboard.press('Alt+Shift+h');
    await expect(notesPanel).toBeVisible();
    await page.locator('#highlight-select-current').click();
    await expect(selectionBar).toBeHidden();
    await expect(clearSelectionBtn).toBeVisible();

    const firstRow = page.locator('#highlights-list .highlight-item').first();
    await firstRow.locator('.highlight-edit-button').click();
    await expect(firstRow.locator('.highlight-edit-textarea')).toBeVisible();
    await expect(firstRow.locator('.highlight-edit-textarea')).toBeFocused();

    // 1st Escape: cancels inline note editing only; active selection and panel remain open
    await page.keyboard.press('Escape');
    await expect(firstRow.locator('.highlight-edit-textarea')).toBeHidden();
    await expect(firstRow.locator('.highlight-edit-button')).toBeFocused();
    await expect(clearSelectionBtn).toBeVisible();
    await expect(notesPanel).toBeVisible();

    // 2nd Escape: clears active selection while keeping #notes-panel open
    await page.keyboard.press('Escape');
    await expect(clearSelectionBtn).toBeHidden();
    await expect(selectionBar).toBeHidden();
    await expect(notesPanel).toBeVisible();
    await expect(firstRow.locator('.highlight-edit-button')).toBeFocused();

    // 3rd Escape: closes #notes-panel and restores focus to #notes-toggle
    await page.keyboard.press('Escape');
    await expect(notesPanel).toBeHidden();
    await expect(notesToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(notesToggle).toBeFocused();

    expect(pageErrors).toEqual([]);
  });

  test('disambiguates same-chapter highlight labels and links inline edit form with aria-controls', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, createHighlightableEpub(), 'moby-highlights-same-chapter.epub');

    // Create two distinct highlights in Chapter 1: Loomings
    await selectTextInContentFrame(page, '#opening', 0, 16);
    await page.locator('#highlight-selection-save').click();
    await expect.poll(() => countStoredHighlightsInIdb(page)).toBe(1);

    await selectTextInContentFrame(page, '#opening', 17, 50);
    await page.locator('#highlight-selection-save').click();
    await expect.poll(() => countStoredHighlightsInIdb(page)).toBe(2);

    // Open #notes-panel (Highlights tab)
    await openNotesTab(page, 'highlights');
    await expect(page.locator('#notes-panel')).toBeVisible();

    const items = page.locator('#highlights-list .highlight-item');
    await expect(items).toHaveCount(2);

    const firstEditBtn = items.nth(0).locator('.highlight-edit-button');
    const secondEditBtn = items.nth(1).locator('.highlight-edit-button');
    const firstRemoveBtn = items.nth(0).locator('.highlight-remove-button');
    const secondRemoveBtn = items.nth(1).locator('.highlight-remove-button');

    const firstEditLabel = await firstEditBtn.getAttribute('aria-label');
    const secondEditLabel = await secondEditBtn.getAttribute('aria-label');
    const firstRemoveLabel = await firstRemoveBtn.getAttribute('aria-label');
    const secondRemoveLabel = await secondRemoveBtn.getAttribute('aria-label');

    expect(firstEditLabel).toContain('Add note for highlight in Chapter 1: Loomings');
    expect(secondEditLabel).toContain('Add note for highlight in Chapter 1: Loomings');
    expect(firstEditLabel).not.toBe(secondEditLabel);

    expect(firstRemoveLabel).toContain('Remove highlight in Chapter 1: Loomings');
    expect(secondRemoveLabel).toContain('Remove highlight in Chapter 1: Loomings');
    expect(firstRemoveLabel).not.toBe(secondRemoveLabel);

    // Collapsed edit buttons omit aria-controls
    await expect(firstEditBtn).toHaveAttribute('aria-expanded', 'false');
    await expect(firstEditBtn).not.toHaveAttribute('aria-controls', /.+/);
    await expect(secondEditBtn).toHaveAttribute('aria-expanded', 'false');
    await expect(secondEditBtn).not.toHaveAttribute('aria-controls', /.+/);

    // Expanding the first inline note editor links aria-controls to highlight-edit-form-${id}
    const firstHighlightId = await items.nth(0).getAttribute('data-highlight-id');
    expect(firstHighlightId).toBeTruthy();
    const expectedFormId = `highlight-edit-form-${firstHighlightId}`;

    await firstEditBtn.click();
    await expect(firstEditBtn).toHaveAttribute('aria-expanded', 'true');
    await expect(firstEditBtn).toHaveAttribute('aria-controls', expectedFormId);
    await expect(secondEditBtn).not.toHaveAttribute('aria-controls', /.+/);

    const editForm = items.nth(0).locator('.highlight-edit-form');
    await expect(editForm).toBeVisible();
    await expect(editForm).toHaveAttribute('id', expectedFormId);
    const editFormLabel = await editForm.getAttribute('aria-label');
    expect(editFormLabel).toContain('Edit note for highlight in Chapter 1: Loomings: “Call me Ishmael.”');

    // Escape collapses the inline editor and removes aria-controls
    await page.keyboard.press('Escape');
    await expect(editForm).toBeHidden();
    await expect(firstEditBtn).toHaveAttribute('aria-expanded', 'false');
    await expect(firstEditBtn).not.toHaveAttribute('aria-controls', /.+/);

    expect(pageErrors).toEqual([]);
  });

  test('renders 3px accent borders on highlight previews and saved quotes across all themes and forced-colors mode', async ({
    page,
  }) => {
    const readBorderStyles = () =>
      page.evaluate(() => {
        const preview = document.querySelector('#highlight-selection-preview');
        const quote = document.querySelector('#highlights-list .highlight-quote');
        const previewStyle = preview ? getComputedStyle(preview) : null;
        const quoteStyle = quote ? getComputedStyle(quote) : null;
        return {
          hasSelection: preview?.classList.contains('has-selection') ?? null,
          previewWidth: previewStyle?.borderInlineStartWidth ?? null,
          previewStyle: previewStyle?.borderInlineStartStyle ?? null,
          previewColor: previewStyle?.borderInlineStartColor ?? null,
          quoteWidth: quoteStyle?.borderInlineStartWidth ?? null,
          quoteStyle: quoteStyle?.borderInlineStartStyle ?? null,
          quoteColor: quoteStyle?.borderInlineStartColor ?? null,
        };
      });

    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, createHighlightableEpub(), 'moby-highlights-borders.epub');

    // Save one highlight so .highlight-quote is rendered
    await page.keyboard.press('Alt+h');
    await expect.poll(() => countStoredHighlightsInIdb(page)).toBe(1);

    for (const theme of ['light', 'sepia', 'dark', 'high-contrast'] as const) {
      await openReadingSettings(page);
      await page.locator('#typography-theme').selectOption(theme);
      await openNotesTab(page, 'highlights');
      await expect(page.locator('#notes-panel')).toBeVisible();

      // Active sentence preview and saved quote both render 3px solid --accent border
      await page.locator('#highlight-select-next').click();
      await expect(page.locator('#highlight-selection-preview')).toHaveClass(/has-selection/);
      const activeStyles = await readBorderStyles();
      expect(activeStyles.hasSelection).toBe(true);
      expect(activeStyles.previewWidth).toBe('3px');
      expect(activeStyles.previewStyle).toBe('solid');
      expect(activeStyles.previewColor).not.toBe('rgba(0, 0, 0, 0)');
      expect(activeStyles.quoteWidth).toBe('3px');
      expect(activeStyles.quoteStyle).toBe('solid');
      expect(activeStyles.quoteColor).toBe(activeStyles.previewColor);

      // Clear selection before next theme iteration
      await page.locator('#highlight-clear-selection').click();
      await expect(page.locator('#highlight-selection-preview')).not.toHaveClass(/has-selection/);
    }

    // Verify forced-colors: active uses 3px solid Highlight for preview and saved quote
    await page.emulateMedia({ colorScheme: 'dark', forcedColors: 'active' });
    const forcedProbe = await page.evaluate(() => {
      const probe = document.createElement('div');
      probe.style.borderLeftColor = 'Highlight';
      document.body.appendChild(probe);
      const highlight = getComputedStyle(probe).borderLeftColor;
      probe.remove();
      return { highlight };
    });

    await page.locator('#highlight-select-next').click();
    await expect(page.locator('#highlight-selection-preview')).toHaveClass(/has-selection/);
    const forcedActive = await readBorderStyles();
    expect(forcedActive.previewWidth).toBe('3px');
    expect(forcedActive.previewStyle).toBe('solid');
    expect(forcedActive.previewColor).toBe(forcedProbe.highlight);
    expect(forcedActive.quoteWidth).toBe('3px');
    expect(forcedActive.quoteStyle).toBe('solid');
    expect(forcedActive.quoteColor).toBe(forcedProbe.highlight);
  });

  test('dismisses open panels and mobile bottom sheet before highlight selection bar on Escape', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const selectionBar = page.locator('#highlight-selection-bar');
    const tocPanel = page.locator('#toc-panel');
    const tocToggle = page.locator('#toc-toggle');
    const bottomSheet = page.locator('#reader-bottom-sheet');

    // 1. Desktop (1280x720): Escape closes #toc-panel before #highlight-selection-bar
    await page.setViewportSize({ width: 1280, height: 720 });
    await openEpubBuffer(page, createHighlightableEpub(), 'moby-highlights-escape-panels.epub');

    await selectTextInContentFrame(page, '#opening', 0, 16);
    await expect(selectionBar).toBeVisible();

    await tocToggle.click();
    await expect(tocPanel).toBeVisible();
    await expect(selectionBar).toBeVisible();

    // 1st Escape: closes #toc-panel and restores focus to #toc-toggle, keeping #highlight-selection-bar intact
    await page.keyboard.press('Escape');
    await expect(tocPanel).toBeHidden();
    await expect(tocToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(tocToggle).toBeFocused();
    await expect(selectionBar).toBeVisible();
    await expect(selectionBar).toContainText('Call me Ishmael.');

    // 2nd Escape: now that no panel is open, dismisses #highlight-selection-bar
    await page.keyboard.press('Escape');
    await expect(selectionBar).toBeHidden();

    // Desktop edge case: when focus is inside #highlight-selection-bar with docked #toc-panel open,
    // Escape dismisses #highlight-selection-bar first, then #toc-panel on the next Escape
    await selectTextInContentFrame(page, '#opening', 0, 16);
    await expect(selectionBar).toBeVisible();
    await tocToggle.click();
    await expect(tocPanel).toBeVisible();
    await page.locator('#highlight-selection-dismiss').focus();
    await page.keyboard.press('Escape');
    await expect(selectionBar).toBeHidden();
    await expect(tocPanel).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(tocPanel).toBeHidden();
    await expect(tocToggle).toBeFocused();

    // 2. Mobile (390x844): Escape closes #reader-bottom-sheet / #toc-panel while #highlight-selection-bar stays intact
    await page.setViewportSize({ width: 390, height: 844 });
    await selectTextInContentFrame(page, '#opening', 0, 16);
    await expect(selectionBar).toBeVisible();

    await tocToggle.click();
    await expect(bottomSheet).toBeVisible();
    await expect(tocPanel).toBeVisible();

    // 1st Escape: closes #reader-bottom-sheet and #toc-panel; #highlight-selection-bar remains intact
    await page.keyboard.press('Escape');
    await expect(bottomSheet).toBeHidden();
    await expect(tocPanel).toBeHidden();
    await expect(tocToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(tocToggle).toBeFocused();
    await expect(selectionBar).toBeVisible();
    await expect(selectionBar).toContainText('Call me Ishmael.');

    // 2nd Escape: dismisses #highlight-selection-bar now that no sheet or panel is open
    await page.keyboard.press('Escape');
    await expect(selectionBar).toBeHidden();

    expect(pageErrors).toEqual([]);
  });
});
