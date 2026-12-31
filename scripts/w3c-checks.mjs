// Explicit per-test automated checks for the W3C EPUB 3 reading-system conformance suite.
// Every check verifies the specific behavior described by the W3C test metadata rather than
// a generic file-load check (see docs/TEST_SUITES.md).

import { inflateSync } from 'node:zlib';
import { ZIP_METHOD_BZIP2 } from './w3c-zip.mjs';

const POLL_INTERVAL_MS = 100;
const DEFAULT_WAIT_MS = 8000;

async function pollUntil(predicate, timeoutMs = DEFAULT_WAIT_MS) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await predicate();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
  return null;
}

/**
 * Waits until Katha either displays an error alert in `#error-region` or renders a `blob:`
 * chapter frame inside `#reader-view`.
 */
export async function waitForReaderSettled(page, timeoutMs = DEFAULT_WAIT_MS) {
  return pollUntil(async () => {
    const errorVisible = await page.locator('#error-region').isVisible().catch(() => false);
    if (errorVisible) {
      const errorText = (await page.locator('#error-region').textContent().catch(() => '')) ?? '';
      return { kind: 'error', errorText: errorText.trim(), frame: null };
    }

    const readerVisible = await page.locator('#reader-view').isVisible().catch(() => false);
    if (!readerVisible) return null;

    for (const frame of page.frames()) {
      if (!frame.url().startsWith('blob:')) continue;
      try {
        const ready = await frame.evaluate(
          () => document.readyState === 'complete' && Boolean(document.documentElement),
        );
        if (ready) {
          return { kind: 'frame', errorText: '', frame };
        }
      } catch {
        // Frame may still be navigating.
      }
    }
    return null;
  }, timeoutMs);
}

/**
 * Finds a `blob:` chapter frame whose document text includes `expectedText`.
 */
async function waitForChapterFrameWithText(page, expectedText, timeoutMs = DEFAULT_WAIT_MS) {
  return pollUntil(async () => {
    for (const frame of page.frames()) {
      if (!frame.url().startsWith('blob:')) continue;
      try {
        const text = await frame.evaluate(() => document.documentElement?.textContent ?? '');
        if (text.includes(expectedText)) {
          return frame;
        }
      } catch {
        // Frame may still be navigating.
      }
    }
    return null;
  }, timeoutMs);
}

async function getChapterFrameText(frame) {
  return frame.evaluate(() => (document.documentElement?.textContent ?? '').replace(/\s+/g, ' ').trim());
}

/**
 * Captures a screenshot of `locatorSelector` as rendered, temporarily overrides a CSS property
 * on `targetSelector` to `overrideValue`, captures a second screenshot, restores the property,
 * and returns whether the two rendered PNGs differ.
 */
async function screenshotDiffsWhenStyleOverridden(
  frame,
  locatorSelector,
  targetSelector,
  property,
  overrideValue,
) {
  const loc = frame.locator(locatorSelector).first();
  if (typeof loc.scrollIntoViewIfNeeded === 'function') {
    await loc.scrollIntoViewIfNeeded();
  }
  const onBuf = await loc.screenshot();
  const prev = await frame.evaluate(
    ({ sel, prop, val }) => {
      const el = sel === ':root' ? document.documentElement : document.querySelector(sel);
      if (!el) return { found: false, value: '', priority: '' };
      const value = el.style.getPropertyValue(prop);
      const priority = el.style.getPropertyPriority(prop);
      el.style.setProperty(prop, val, 'important');
      return { found: true, value, priority };
    },
    { sel: targetSelector, prop: property, val: overrideValue },
  );
  if (!prev?.found) {
    return { found: false, differs: false };
  }
  try {
    const offBuf = await loc.screenshot();
    return { found: true, differs: Buffer.compare(onBuf, offBuf) !== 0 };
  } finally {
    await frame
      .evaluate(
        ({ sel, prop, value, priority }) => {
          const el = sel === ':root' ? document.documentElement : document.querySelector(sel);
          if (!el) return;
          if (value) {
            el.style.setProperty(prop, value, priority);
          } else {
            el.style.removeProperty(prop);
          }
        },
        { sel: targetSelector, prop: property, value: prev.value, priority: prev.priority },
      )
      .catch(() => undefined);
  }
}

async function openMoreMenu(page) {
  const menu = page.locator('#reader-more-menu');
  if (!(await menu.isVisible())) {
    await page.locator('#more-menu-button').click();
    await menu.waitFor({ state: 'visible', timeout: 5000 });
  }
}

async function selectReadingLayout(page, mode) {
  await openMoreMenu(page);
  await page.locator(mode === 'paginated' ? '#layout-paginated' : '#layout-scrolled').click();
}

async function openNotesBookmarks(page) {
  const panel = page.locator('#notes-panel');
  if (!(await panel.isVisible())) {
    const barBtn = page.locator('#notes-toggle');
    if (await barBtn.isVisible()) {
      await barBtn.click();
    } else {
      await openMoreMenu(page);
      await page.locator('#menu-notes-toggle').click();
    }
    await panel.waitFor({ state: 'visible', timeout: 5000 });
  }
  const tab = page.locator('#notes-tab-bookmarks');
  if ((await tab.getAttribute('aria-selected')) !== 'true') {
    await tab.click();
  }
}

async function toggleReadAloud(page) {
  const barBtn = page.locator('#read-aloud-toggle');
  if (await barBtn.isVisible()) {
    await barBtn.click();
  } else {
    await openMoreMenu(page);
    await page.locator('#menu-read-aloud-toggle').click();
  }
}

async function checkOpensWithExpectedText(ctx, expectedText, forbiddenText = null) {
  const settled = await waitForReaderSettled(ctx.page);
  if (!settled) {
    return { pass: false, detail: 'Reader timed out before rendering a chapter frame or error' };
  }
  if (settled.kind === 'error') {
    return { pass: false, detail: `Reader reported error: ${settled.errorText}` };
  }
  const frame = await waitForChapterFrameWithText(ctx.page, expectedText, 4000);
  if (!frame) {
    const actual = await getChapterFrameText(settled.frame).catch(() => '');
    return {
      pass: false,
      detail: `Expected "${expectedText}", got "${actual.slice(0, 120)}"`,
    };
  }
  if (forbiddenText) {
    const actual = await getChapterFrameText(frame);
    if (actual.includes(forbiddenText)) {
      return { pass: false, detail: `Rendered forbidden text "${forbiddenText}"` };
    }
  }
  return { pass: true, detail: `Rendered "${expectedText}"` };
}

async function checkImageLoads(ctx, selector = 'img') {
  const settled = await waitForReaderSettled(ctx.page);
  if (!settled || settled.kind !== 'frame') {
    return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
  }
  const info = await pollUntil(async () => {
    try {
      const res = await settled.frame.evaluate((sel) => {
        const img = document.querySelector(sel);
        if (!img) return { found: false, complete: false, naturalWidth: 0, naturalHeight: 0 };
        return {
          found: true,
          complete: img.complete,
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
        };
      }, selector);
      return res.found && res.complete && res.naturalWidth > 0 && res.naturalHeight > 0 ? res : null;
    } catch {
      return null;
    }
  }, 4000);

  if (!info) {
    const fallback = await settled.frame
      .evaluate((sel) => {
        const img = document.querySelector(sel);
        if (!img) return 'no <img> element';
        return `complete=${img.complete}, naturalWidth=${img.naturalWidth}, naturalHeight=${img.naturalHeight}`;
      }, selector)
      .catch(() => 'frame evaluation failed');
    return { pass: false, detail: `Image did not load (${fallback})` };
  }
  return { pass: true, detail: `Loaded image ${info.naturalWidth}x${info.naturalHeight}` };
}

async function checkAudioLoads(ctx, selector = 'audio') {
  const settled = await waitForReaderSettled(ctx.page);
  if (!settled || settled.kind !== 'frame') {
    return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
  }
  const info = await pollUntil(async () => {
    try {
      const res = await settled.frame.evaluate(async (sel) => {
        const audio = document.querySelector(sel);
        if (!audio) {
          return {
            found: false,
            src: '',
            readyState: 0,
            duration: NaN,
            currentTime: 0,
            decodedBytes: null,
            playError: null,
            error: null,
          };
        }
        const src = audio.currentSrc || audio.getAttribute('src') || '';
        if (
          !src.startsWith('blob:') ||
          audio.readyState < 2 ||
          !Number.isFinite(audio.duration) ||
          audio.duration <= 0 ||
          audio.error
        ) {
          return {
            found: true,
            src,
            readyState: audio.readyState,
            duration: audio.duration,
            currentTime: audio.currentTime,
            decodedBytes:
              typeof audio.webkitAudioDecodedByteCount === 'number'
                ? audio.webkitAudioDecodedByteCount
                : null,
            playError: null,
            error: audio.error ? { code: audio.error.code, message: audio.error.message || '' } : null,
          };
        }
        let playError = null;
        audio.muted = true;
        try {
          if (audio.paused && audio.currentTime === 0) {
            await audio.play();
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
        } catch (err) {
          playError = err instanceof Error ? err.message : String(err);
        } finally {
          try {
            audio.pause();
          } catch {
            // Ignore pause errors during cleanup.
          }
        }
        return {
          found: true,
          src,
          readyState: audio.readyState,
          duration: audio.duration,
          currentTime: audio.currentTime,
          decodedBytes:
            typeof audio.webkitAudioDecodedByteCount === 'number'
              ? audio.webkitAudioDecodedByteCount
              : null,
          playError,
          error: audio.error ? { code: audio.error.code, message: audio.error.message || '' } : null,
        };
      }, selector);
      const hasDecodedBytes = res.decodedBytes === null || res.decodedBytes > 0;
      return res.found &&
        res.src.startsWith('blob:') &&
        res.readyState >= 2 &&
        Number.isFinite(res.duration) &&
        res.duration > 0 &&
        res.currentTime > 0 &&
        hasDecodedBytes &&
        res.playError === null &&
        res.error === null
        ? res
        : null;
    } catch {
      return null;
    }
  }, 4000);

  if (!info) {
    const fallback = await settled.frame
      .evaluate((sel) => {
        const audio = document.querySelector(sel);
        if (!audio) return 'no <audio> element';
        const src = audio.currentSrc || audio.getAttribute('src') || '';
        const err = audio.error ? `code=${audio.error.code}` : 'null';
        const decoded =
          typeof audio.webkitAudioDecodedByteCount === 'number'
            ? audio.webkitAudioDecodedByteCount
            : 'n/a';
        return `src=${src || '(empty)'}, readyState=${audio.readyState}, duration=${audio.duration}, currentTime=${audio.currentTime}, decodedBytes=${decoded}, error=${err}`;
      }, selector)
      .catch(() => 'frame evaluation failed');
    return { pass: false, detail: `Audio failed codec decoding/playback (${fallback})` };
  }
  const decodedPart = info.decodedBytes !== null ? `, decodedBytes=${info.decodedBytes}` : '';
  return {
    pass: true,
    detail: `Decoded and played audio (duration=${info.duration.toFixed(2)}s, currentTime=${info.currentTime.toFixed(2)}s, readyState=${info.readyState}${decodedPart})`,
  };
}

async function checkFontFaceLoads(ctx, expectedFamily, targetSelector) {
  const settled = await waitForReaderSettled(ctx.page);
  if (!settled || settled.kind !== 'frame') {
    return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
  }

  const result = await settled.frame.evaluate(
    async ({ family, selector }) => {
      await document.fonts.ready;
      const loadedFaces = [...document.fonts]
        .filter((f) => f.status === 'loaded')
        .map((f) => f.family.replace(/^['"]|['"]$/g, ''));
      const el = document.querySelector(selector);
      const computedFamily = el ? getComputedStyle(el).fontFamily : '';
      const loaded = loadedFaces.some((f) => f.toLowerCase() === family.toLowerCase());
      const applied = computedFamily.toLowerCase().includes(family.toLowerCase());
      return { loaded, applied, loadedFaces, computedFamily };
    },
    { family: expectedFamily, selector: targetSelector },
  );

  if (!result.loaded || !result.applied) {
    return {
      pass: false,
      detail: `Font "${expectedFamily}" loaded=${result.loaded}, applied=${result.applied} (loadedFaces=[${result.loadedFaces.join(', ')}], computed="${result.computedFamily}")`,
    };
  }
  return { pass: true, detail: `Loaded and applied @font-face "${expectedFamily}"` };
}

async function checkFontFaceDoesNotLoad(ctx, forbiddenFamily, targetSelector) {
  const settled = await waitForReaderSettled(ctx.page);
  if (!settled || settled.kind !== 'frame') {
    return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
  }

  const result = await settled.frame.evaluate(
    async ({ family, selector }) => {
      const el = document.querySelector(selector);
      if (!el) {
        return { found: false, loaded: false, loadedFaces: [] };
      }
      el.getBoundingClientRect();
      await document.fonts.ready;
      const loadedFaces = [...document.fonts]
        .filter((f) => f.status === 'loaded')
        .map((f) => f.family.replace(/^['"]|['"]$/g, ''));
      const loaded = loadedFaces.some((f) => f.toLowerCase() === family.toLowerCase());
      return { found: true, loaded, loadedFaces };
    },
    { family: forbiddenFamily, selector: targetSelector },
  );

  if (!result.found) {
    return {
      pass: false,
      detail: `Target element "${targetSelector}" not found in chapter document`,
    };
  }
  if (result.loaded) {
    return {
      pass: false,
      detail: `Font "${forbiddenFamily}" unexpectedly loaded (loadedFaces=[${result.loadedFaces.join(', ')}])`,
    };
  }
  return {
    pass: true,
    detail: `Font "${forbiddenFamily}" did not load on "${targetSelector}" (loadedFaces=[${result.loadedFaces.join(', ')}])`,
  };
}

export const MALFORMED_XHTML_ERROR_MESSAGE =
  'Could not display this chapter because it contains malformed XHTML.';
export const UNSUPPORTED_COMPRESSION_ERROR_MESSAGE =
  'Unsafe EPUB archive rejected: this file uses an unsupported compression format.';
export const MALFORMED_ARCHIVE_ERROR_MESSAGE =
  'Unsafe EPUB archive rejected: this file is damaged or not structured like a valid EPUB archive.';

async function checkArchiveRejected(ctx, expectedErrorMessage) {
  const settled = await waitForReaderSettled(ctx.page);
  if (!settled) {
    return { pass: false, detail: 'Reader timed out without reporting an archive rejection error' };
  }
  if (settled.kind !== 'error') {
    return { pass: false, detail: 'Invalid ZIP container rendered a chapter frame instead of being rejected' };
  }
  if (settled.errorText !== expectedErrorMessage) {
    return {
      pass: false,
      detail: `Expected archive rejection alert "${expectedErrorMessage}", got "${settled.errorText}"`,
    };
  }
  return { pass: true, detail: `Archive rejected with alert: ${settled.errorText}` };
}

async function checkXmlErrorReported(ctx) {
  const settled = await waitForReaderSettled(ctx.page);
  if (!settled) {
    return { pass: false, detail: 'Reader timed out without reporting an XML error' };
  }
  if (settled.kind === 'error') {
    if (settled.errorText === MALFORMED_XHTML_ERROR_MESSAGE) {
      return { pass: true, detail: `Reader reported malformed XHTML error: ${settled.errorText}` };
    }
    return {
      pass: false,
      detail: `Reader reported unrelated error alert instead of malformed XHTML error: "${settled.errorText}"`,
    };
  }
  const hasParserError = await settled.frame
    .evaluate(() => Boolean(document.querySelector('parsererror')))
    .catch(() => false);
  if (hasParserError) {
    return { pass: true, detail: 'XML parsererror rendered in chapter document' };
  }
  return { pass: false, detail: 'Malformed XML rendered without any reader error or parsererror' };
}

async function checkTitleDirection(ctx, { expectedTitle, expectedDirAttr, expectedComputedDir }) {
  const settled = await waitForReaderSettled(ctx.page);
  if (!settled || settled.kind !== 'frame') {
    return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
  }
  const heading = await ctx.page.evaluate(() => {
    const el = document.querySelector('#page-heading');
    if (!el) return null;
    return {
      text: (el.textContent ?? '').trim(),
      dirAttr: el.getAttribute('dir'),
      computedDir: getComputedStyle(el).direction,
    };
  });
  if (!heading) {
    return { pass: false, detail: 'Missing #page-heading element' };
  }
  if (
    heading.text !== expectedTitle ||
    heading.dirAttr !== expectedDirAttr ||
    heading.computedDir !== expectedComputedDir
  ) {
    return {
      pass: false,
      detail: `Heading mismatch: expected title=${JSON.stringify(expectedTitle)}, dir=${JSON.stringify(expectedDirAttr)}, computed=${JSON.stringify(expectedComputedDir)}; got ${JSON.stringify(heading)}`,
    };
  }

  await ctx.page.getByRole('button', { name: 'Back to library' }).click();
  await ctx.page.locator('#book-list').waitFor({ state: 'visible', timeout: 5000 });
  const cardTitle = await ctx.page.evaluate(() => {
    const el = document.querySelector('#book-list li .book-title');
    if (!el) return null;
    return {
      text: (el.textContent ?? '').trim(),
      dirAttr: el.getAttribute('dir'),
      computedDir: getComputedStyle(el).direction,
    };
  });
  if (!cardTitle) {
    return { pass: false, detail: 'Missing .book-title element in library card' };
  }
  if (
    cardTitle.text !== expectedTitle ||
    cardTitle.dirAttr !== expectedDirAttr ||
    cardTitle.computedDir !== expectedComputedDir
  ) {
    return {
      pass: false,
      detail: `Library card title mismatch: expected dir=${JSON.stringify(expectedDirAttr)}, computed=${JSON.stringify(expectedComputedDir)}; got ${JSON.stringify(cardTitle)}`,
    };
  }
  return {
    pass: true,
    detail: `Title "${heading.text}" rendered with dir=${JSON.stringify(heading.dirAttr)} (computed ${heading.computedDir}) in reader and library`,
  };
}

async function checkReflowableSpineProgression(ctx, expectedDir) {
  const settled = await waitForReaderSettled(ctx.page);
  if (!settled || settled.kind !== 'frame') {
    return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
  }

  await selectReadingLayout(ctx.page, 'paginated');
  const paginatorDir = await pollUntil(async () => {
    const dir = await ctx.page.evaluate(() => {
      const paginator = document.querySelector('foliate-paginator');
      return paginator?.getAttribute('dir') ?? null;
    });
    return dir === expectedDir ? dir : null;
  }, 4000);

  if (!paginatorDir) {
    const actualDir = await ctx.page.evaluate(
      () => document.querySelector('foliate-paginator')?.getAttribute('dir') ?? null,
    );
    return {
      pass: false,
      detail: `Expected <foliate-paginator dir="${expectedDir}">, got dir=${JSON.stringify(actualDir)}`,
    };
  }

  const expectedPages = [
    'This page must appear first.',
    'This page must appear second',
    'This page must appear third',
    'This page must appear last',
  ];

  const firstFrame = await waitForChapterFrameWithText(ctx.page, expectedPages[0], 4000);
  if (!firstFrame) {
    return { pass: false, detail: `Initial page did not display "${expectedPages[0]}"` };
  }

  const forwardKey = expectedDir === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
  const backwardKey = expectedDir === 'rtl' ? 'ArrowRight' : 'ArrowLeft';

  await ctx.page.locator('#reader-viewport').focus();
  for (let i = 1; i < expectedPages.length; i += 1) {
    await ctx.page.waitForTimeout(150);
    await ctx.page.keyboard.press(forwardKey);
    const frame = await waitForChapterFrameWithText(ctx.page, expectedPages[i], 4000);
    if (!frame) {
      return {
        pass: false,
        detail: `Pressing ${forwardKey} did not advance to page ${i + 1} ("${expectedPages[i]}")`,
      };
    }
  }

  await ctx.page.waitForTimeout(150);
  await ctx.page.keyboard.press(backwardKey);
  const backFrame = await waitForChapterFrameWithText(ctx.page, expectedPages[2], 4000);
  if (!backFrame) {
    return {
      pass: false,
      detail: `Pressing ${backwardKey} did not return to page 3 ("${expectedPages[2]}")`,
    };
  }

  return {
    pass: true,
    detail: `Reflowable paginator used dir="${expectedDir}" and navigated all 4 pages via ${forwardKey}/${backwardKey}`,
  };
}

async function readLibraryCardMetadata(page) {
  await page.getByRole('button', { name: 'Back to library' }).click();
  await page.locator('#book-list').waitFor({ state: 'visible', timeout: 5000 });
  return page.evaluate(() => {
    const items = [...document.querySelectorAll('#book-list li')];
    const first = items[0];
    if (!first) return null;
    return {
      fullText: first.textContent ?? '',
      titleText: first.querySelector('.book-title, h3, strong')?.textContent ?? '',
      authorText: first.querySelector('.book-author, .book-creator, p')?.textContent ?? '',
      spans: [...first.querySelectorAll('*')].map((el) => ({
        tag: el.tagName.toLowerCase(),
        cls: el.className,
        text: el.textContent ?? '',
      })),
    };
  });
}

async function openTocAndInspect(page) {
  const tocPanel = page.locator('#toc-panel');
  const alreadyVisible = await tocPanel.isVisible().catch(() => false);
  if (!alreadyVisible) {
    await page.getByRole('button', { name: 'Table of contents' }).click({ timeout: 4000 });
    await tocPanel.waitFor({ state: 'visible', timeout: 5000 });
  }
  return page.evaluate(() => {
    const list = document.querySelector('#toc-list');
    if (!list) return null;
    const buttons = [...list.querySelectorAll('button[data-toc-href]')];
    const items = buttons.map((btn) => {
      const style = getComputedStyle(btn);
      const rect = btn.getBoundingClientRect();
      return {
        label: (btn.textContent ?? '').replace(/\s+/g, ' ').trim(),
        href: btn.dataset.tocHref ?? '',
        visible:
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0,
      };
    });
    const listStyleTypes = [
      getComputedStyle(list).listStyleType,
      ...[...list.querySelectorAll('ol, li')].map((el) => getComputedStyle(el).listStyleType),
    ];
    return { items, listStyleTypes };
  });
}

async function checkTocLabels(ctx, expectedLabels) {
  const settled = await waitForReaderSettled(ctx.page);
  if (!settled || settled.kind !== 'frame') {
    return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
  }
  const toc = await openTocAndInspect(ctx.page);
  if (!toc) {
    return { pass: false, detail: 'TOC list (#toc-list) not found after opening #toc-panel' };
  }
  const visibleItems = toc.items.filter((item) => item.visible);
  const actualLabels = visibleItems.map((item) => item.label);
  const matches =
    actualLabels.length === expectedLabels.length &&
    expectedLabels.every((label, idx) => actualLabels[idx] === label);
  if (!matches) {
    return {
      pass: false,
      detail: `Expected visible TOC labels ${JSON.stringify(expectedLabels)}, got ${JSON.stringify(actualLabels)}`,
    };
  }
  return { pass: true, detail: `Rendered visible TOC labels ${JSON.stringify(actualLabels)}`, toc };
}

async function checkNavHiddenInSpine(ctx, requireHiddenAttr) {
  const settled = await waitForReaderSettled(ctx.page);
  if (!settled || settled.kind !== 'frame') {
    return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
  }
  const spineState = await settled.frame.evaluate(() => {
    const items = [...document.querySelectorAll('nav ol li')];
    const first = items[0];
    const second = items[1];
    if (!first || !second) return null;
    return {
      firstDisplay: getComputedStyle(first).display,
      secondDisplay: getComputedStyle(second).display,
      secondHiddenAttr: second.hasAttribute('hidden'),
    };
  });
  if (
    !spineState ||
    spineState.firstDisplay === 'none' ||
    spineState.secondDisplay !== 'none' ||
    (requireHiddenAttr && !spineState.secondHiddenAttr)
  ) {
    return {
      pass: false,
      detail: `Spine nav document did not hide second item as expected (${JSON.stringify(spineState)})`,
    };
  }
  const tocRes = await checkTocLabels(ctx, ['The first link', 'The second link']);
  if (!tocRes.pass) return tocRes;
  return {
    pass: true,
    detail: 'Second nav item hidden in spine document while both links remain visible in #toc-list',
  };
}

async function checkNavImageLabelAndNavigate(ctx) {
  const tocRes = await checkTocLabels(ctx, [
    'Start page',
    'Description of the Abbey of Sénanque',
  ]);
  if (!tocRes.pass) return tocRes;
  await ctx.page
    .getByRole('button', { name: 'Description of the Abbey of Sénanque', exact: true })
    .click({ timeout: 4000 });
  const targetFrame = await waitForChapterFrameWithText(
    ctx.page,
    'This is the placeholder of a more detailed description of the Abbey of Sénanque, in France.',
    5000,
  );
  if (!targetFrame) {
    return {
      pass: false,
      detail: 'Clicking image-alt TOC link did not navigate to senanque.xhtml',
    };
  }
  return {
    pass: true,
    detail: 'Extracted image alt label "Description of the Abbey of Sénanque" and navigated to senanque.xhtml',
  };
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Decodes an 8-bit non-interlaced PNG buffer into RGBA pixels using Node's built-in zlib.
 */
export function decodePngPixels(pngBuffer) {
  const buf = Buffer.isBuffer(pngBuffer) ? pngBuffer : Buffer.from(pngBuffer);
  if (
    buf.length < 24 ||
    buf[0] !== 0x89 ||
    buf[1] !== 0x50 ||
    buf[2] !== 0x4e ||
    buf[3] !== 0x47 ||
    buf[4] !== 0x0d ||
    buf[5] !== 0x0a ||
    buf[6] !== 0x1a ||
    buf[7] !== 0x0a
  ) {
    throw new Error('Invalid PNG signature');
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks = [];

  let offset = 8;
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) break;

    if (type === 'IHDR') {
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8];
      colorType = buf[dataStart + 9];
    } else if (type === 'IDAT') {
      idatChunks.push(buf.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  if (width <= 0 || height <= 0 || bitDepth !== 8) {
    throw new Error(`Unsupported PNG format (${width}x${height}, bitDepth=${bitDepth}, colorType=${colorType})`);
  }

  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 0 ? 1 : 0;
  if (bpp === 0) {
    throw new Error(`Unsupported PNG colorType=${colorType}`);
  }

  const inflated = inflateSync(Buffer.concat(idatChunks));
  const stride = width * bpp;
  const raw = new Uint8Array(height * stride);

  let inPos = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = inflated[inPos++];
    const rowStart = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const byte = inflated[inPos++];
      const left = x >= bpp ? raw[rowStart + x - bpp] : 0;
      const up = y > 0 ? raw[rowStart - stride + x] : 0;
      const upLeft = y > 0 && x >= bpp ? raw[rowStart - stride + x - bpp] : 0;
      let val = byte;
      if (filter === 1) val = (byte + left) & 0xff;
      else if (filter === 2) val = (byte + up) & 0xff;
      else if (filter === 3) val = (byte + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) val = (byte + paethPredictor(left, up, upLeft)) & 0xff;
      raw[rowStart + x] = val;
    }
  }

  const data = new Uint8Array(width * height * 4);
  for (let i = 0, p = 0; i < width * height; i += 1, p += 4) {
    const s = i * bpp;
    if (colorType === 6) {
      data[p] = raw[s];
      data[p + 1] = raw[s + 1];
      data[p + 2] = raw[s + 2];
      data[p + 3] = raw[s + 3];
    } else if (colorType === 2) {
      data[p] = raw[s];
      data[p + 1] = raw[s + 1];
      data[p + 2] = raw[s + 2];
      data[p + 3] = 255;
    } else if (colorType === 4) {
      data[p] = raw[s];
      data[p + 1] = raw[s];
      data[p + 2] = raw[s];
      data[p + 3] = raw[s + 1];
    } else {
      data[p] = raw[s];
      data[p + 1] = raw[s];
      data[p + 2] = raw[s];
      data[p + 3] = 255;
    }
  }

  return { width, height, data };
}

export function countMatchingPixels(pngBuffer, predicate) {
  const { width, height, data } = decodePngPixels(pngBuffer);
  let matches = 0;
  const total = width * height;
  for (let i = 0; i < data.length; i += 4) {
    if (predicate(data[i], data[i + 1], data[i + 2], data[i + 3])) {
      matches += 1;
    }
  }
  return { width, height, total, matches };
}

const isRedPixel = (r, g, b) => r > 200 && g < 60 && b < 60;
const isGreenStarPixel = (r, g, b) => g - r > 25 && g - b > 25;
const isNonWhitePixel = (r, g, b) => r < 245 || g < 245 || b < 245;

async function getFxlHostBox(page) {
  return page.evaluate(() => {
    const el = document.querySelector('foliate-fxl');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
}

async function getFxlVisibleFrames(page) {
  const visible = [];
  for (const frame of page.frames()) {
    if (!frame.url().startsWith('blob:')) continue;
    try {
      const el = await frame.frameElement();
      const box = el ? await el.boundingBox() : null;
      if (!box || box.width <= 1 || box.height <= 1) continue;
      const info = await frame.evaluate(() => ({
        text: (document.documentElement?.textContent ?? '').replace(/\s+/g, ' ').trim(),
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
      }));
      visible.push({ frame, url: frame.url(), box, ...info });
    } catch {
      // Frame may be navigating or detached.
    }
  }
  visible.sort((a, b) => a.box.x - b.box.x);
  return visible;
}

function fxlSpreadSignature(frames) {
  return frames.map((f) => `${f.url}:${Math.round(f.box.x)}:${Math.round(f.box.width)}`).join('|');
}

async function waitForFxlFrames(page, predicate, timeoutMs = 4000) {
  return pollUntil(async () => {
    const frames = await getFxlVisibleFrames(page);
    return frames.length > 0 && predicate(frames) ? frames : null;
  }, timeoutMs);
}

async function ensureFxlSettled(ctx) {
  const settled = await waitForReaderSettled(ctx.page);
  if (!settled || settled.kind !== 'frame') {
    return { ok: false, result: { pass: false, detail: settled?.errorText || 'No chapter frame rendered' } };
  }
  const hostBox = await pollUntil(async () => {
    const box = await getFxlHostBox(ctx.page);
    return box && box.width > 10 && box.height > 10 ? box : null;
  }, 4000);
  if (!hostBox) {
    return {
      ok: false,
      result: { pass: false, detail: 'Expected fixed-layout <foliate-fxl> element with non-zero size' },
    };
  }
  const frames = await waitForFxlFrames(ctx.page, (f) => f.length > 0, 4000);
  if (!frames) {
    return { ok: false, result: { pass: false, detail: 'No visible fixed-layout chapter frames rendered' } };
  }
  return { ok: true, hostBox, frames };
}

async function advanceFxlSpread(page, prevFrames, key = 'ArrowRight') {
  const prevSig = fxlSpreadSignature(prevFrames);
  await page.locator('#reader-viewport').focus();
  await page.keyboard.press(key);
  const next = await waitForFxlFrames(page, (frames) => fxlSpreadSignature(frames) !== prevSig, 3000);
  if (next) {
    await page.waitForTimeout(150);
    return getFxlVisibleFrames(page);
  }
  return null;
}

function isFlushSpreadPair(left, right) {
  const gap = Math.abs(right.box.x - (left.box.x + left.box.width));
  const yDiff = Math.abs(left.box.y - right.box.y);
  return { ok: left.box.x < right.box.x && gap <= 1.5 && yDiff <= 1.5, gap, yDiff };
}

function isHorizontallyCentered(frameBox, hostBox, tolerance = 3) {
  const frameCenter = frameBox.x + frameBox.width / 2;
  const hostCenter = hostBox.x + hostBox.width / 2;
  const diff = Math.abs(frameCenter - hostCenter);
  return { ok: diff <= tolerance, diff, frameCenter, hostCenter };
}

async function screenshotBox(page, box) {
  const vp = page.viewportSize() ?? { width: 1280, height: 800 };
  const x = Math.max(0, Math.floor(box.x));
  const y = Math.max(0, Math.floor(box.y));
  const right = Math.min(vp.width, Math.ceil(box.x + box.width));
  const bottom = Math.min(vp.height, Math.ceil(box.y + box.height));
  const width = Math.max(1, right - x);
  const height = Math.max(1, bottom - y);
  return page.screenshot({ type: 'png', clip: { x, y, width, height } });
}

async function checkReflowableDefaultLayout(ctx) {
  const settled = await waitForReaderSettled(ctx.page);
  if (!settled || settled.kind !== 'frame') {
    return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
  }
  const elements = await ctx.page.evaluate(() => ({
    hasPaginator: Boolean(document.querySelector('foliate-paginator')),
    hasFxl: Boolean(document.querySelector('foliate-fxl')),
  }));
  if (!elements.hasPaginator || elements.hasFxl) {
    return {
      pass: false,
      detail: `Expected reflowable <foliate-paginator> without <foliate-fxl>, got ${JSON.stringify(elements)}`,
    };
  }
  const frame = await waitForChapterFrameWithText(
    ctx.page,
    'This test passes if this page renders as a reflowable document.',
    4000,
  );
  if (!frame) {
    return { pass: false, detail: 'Expected reflowable document body text did not render' };
  }
  const wideHeight = await frame.evaluate(() => document.body.getBoundingClientRect().height);
  await ctx.page.setViewportSize({ width: 600, height: 1000 });
  const reflowed = await pollUntil(async () => {
    const narrowHeight = await frame.evaluate(() => document.body.getBoundingClientRect().height).catch(() => 0);
    return narrowHeight > wideHeight + 20 ? narrowHeight : null;
  }, 4000);
  if (!reflowed) {
    const actualNarrow = await frame.evaluate(() => document.body.getBoundingClientRect().height).catch(() => 0);
    return {
      pass: false,
      detail: `Document did not reflow when narrowed (wideHeight=${Math.round(wideHeight)}, narrowHeight=${Math.round(actualNarrow)})`,
    };
  }
  return {
    pass: true,
    detail: `Rendered in <foliate-paginator> and reflowed on resize (${Math.round(wideHeight)}px -> ${Math.round(reflowed)}px)`,
  };
}

async function checkFxlPrePaginatedPages(ctx) {
  const init = await ensureFxlSettled(ctx);
  if (!init.ok) return init.result;

  const seenPages = new Set();
  const recordPages = (frames) => {
    for (const f of frames) {
      if (f.innerWidth !== 900 || f.innerHeight !== 600) {
        return `Expected 900x600 ICB, got ${f.innerWidth}x${f.innerHeight}`;
      }
      const match = f.text.match(/Page\s+([1-4])\b/);
      if (match) seenPages.add(Number(match[1]));
    }
    return null;
  };

  let frames = init.frames;
  const err0 = recordPages(frames);
  if (err0) return { pass: false, detail: err0 };

  for (let step = 0; step < 3 && seenPages.size < 4; step += 1) {
    const next = await advanceFxlSpread(ctx.page, frames);
    if (!next) break;
    frames = next;
    const err = recordPages(frames);
    if (err) return { pass: false, detail: err };
  }

  if (![1, 2, 3, 4].every((p) => seenPages.has(p))) {
    return {
      pass: false,
      detail: `Expected all 4 pre-paginated spine items in order, saw ${JSON.stringify([...seenPages])}`,
    };
  }
  return { pass: true, detail: 'Displayed all 4 pre-paginated spine items (900x600 ICB) in spine order' };
}

async function checkFxlSyntheticSpreadsFlush(ctx) {
  const init = await ensureFxlSettled(ctx);
  if (!init.ok) return init.result;

  const spread2 = await advanceFxlSpread(ctx.page, init.frames);
  if (!spread2 || spread2.length !== 2) {
    return {
      pass: false,
      detail: `Expected 2-page synthetic spread after advancing from Page 1, got ${spread2?.length ?? 0} frame(s)`,
    };
  }
  if (!spread2[0].text.includes('Page 2') || !spread2[1].text.includes('Page 3')) {
    return {
      pass: false,
      detail: `Expected Page 2 (left) and Page 3 (right), got "${spread2[0].text.slice(0, 30)}" and "${spread2[1].text.slice(0, 30)}"`,
    };
  }
  const flush = isFlushSpreadPair(spread2[0], spread2[1]);
  if (!flush.ok) {
    return {
      pass: false,
      detail: `Synthetic spread frames were not flush (gap=${flush.gap.toFixed(1)}px, yDiff=${flush.yDiff.toFixed(1)}px)`,
    };
  }
  const spread3 = await advanceFxlSpread(ctx.page, spread2);
  if (!spread3 || !spread3.some((f) => f.text.includes('Page 4'))) {
    return { pass: false, detail: 'Advancing past Page 2-3 spread did not reach Page 4' };
  }
  return {
    pass: true,
    detail: `Rendered Page 2 + Page 3 flush synthetic spread (gap=${flush.gap.toFixed(1)}px) and reached Page 4`,
  };
}

async function checkFxlSpreadLandscapeOnly(ctx) {
  const init = await ensureFxlSettled(ctx);
  if (!init.ok) return init.result;

  const spread2 = await advanceFxlSpread(ctx.page, init.frames);
  if (!spread2 || spread2.length !== 2) {
    return {
      pass: false,
      detail: `Expected 2-page synthetic spread in landscape (1280x800), got ${spread2?.length ?? 0} frame(s)`,
    };
  }
  const flush = isFlushSpreadPair(spread2[0], spread2[1]);
  if (!flush.ok) {
    return {
      pass: false,
      detail: `Landscape spread frames not flush (gap=${flush.gap.toFixed(1)}px)`,
    };
  }

  await ctx.page.setViewportSize({ width: 600, height: 1000 });
  const portraitFrames = await waitForFxlFrames(ctx.page, (f) => f.length === 1, 4000);
  if (!portraitFrames) {
    const actual = await getFxlVisibleFrames(ctx.page);
    return {
      pass: false,
      detail: `Expected single-page view in portrait (600x1000), got ${actual.length} visible frame(s)`,
    };
  }
  return {
    pass: true,
    detail: `Rendered 2-page flush spread in landscape (gap=${flush.gap.toFixed(1)}px) and single page in portrait`,
  };
}

async function checkFxlSpreadBoth(ctx) {
  const init = await ensureFxlSettled(ctx);
  if (!init.ok) return init.result;

  const spread2 = await advanceFxlSpread(ctx.page, init.frames);
  if (!spread2 || spread2.length !== 2) {
    return {
      pass: false,
      detail: `Expected 2-page spread in landscape (1280x800), got ${spread2?.length ?? 0} frame(s)`,
    };
  }
  const landFlush = isFlushSpreadPair(spread2[0], spread2[1]);
  if (!landFlush.ok) {
    return { pass: false, detail: `Landscape spread frames not flush (gap=${landFlush.gap.toFixed(1)}px)` };
  }

  await ctx.page.setViewportSize({ width: 600, height: 1000 });
  await ctx.page.waitForTimeout(250);
  const portraitFrames = await waitForFxlFrames(ctx.page, (f) => f.length === 2, 4000);
  if (!portraitFrames) {
    const actual = await getFxlVisibleFrames(ctx.page);
    return {
      pass: false,
      detail: `Expected 2-page synthetic spread to persist in portrait (600x1000) for rendition:spread=both, got ${actual.length} frame(s)`,
    };
  }
  const portFlush = isFlushSpreadPair(portraitFrames[0], portraitFrames[1]);
  if (!portFlush.ok) {
    return { pass: false, detail: `Portrait spread frames not flush (gap=${portFlush.gap.toFixed(1)}px)` };
  }
  return {
    pass: true,
    detail: `Maintained 2-page flush synthetic spread in both landscape (gap=${landFlush.gap.toFixed(1)}px) and portrait (gap=${portFlush.gap.toFixed(1)}px)`,
  };
}

async function checkFxlSpreadNone(ctx) {
  const init = await ensureFxlSettled(ctx);
  if (!init.ok) return init.result;

  let frames = init.frames;
  for (let pageNum = 1; pageNum <= 4; pageNum += 1) {
    if (frames.length !== 1) {
      return {
        pass: false,
        detail: `Expected single centered page for rendition:spread=none at Page ${pageNum}, got ${frames.length} frame(s)`,
      };
    }
    if (!frames[0].text.includes(`Page ${pageNum}`)) {
      return {
        pass: false,
        detail: `Expected Page ${pageNum}, got "${frames[0].text.slice(0, 40)}"`,
      };
    }
    const centered = isHorizontallyCentered(frames[0].box, init.hostBox);
    if (!centered.ok) {
      return {
        pass: false,
        detail: `Page ${pageNum} was not centered in host (centerDiff=${centered.diff.toFixed(1)}px)`,
      };
    }
    if (pageNum < 4) {
      const next = await advanceFxlSpread(ctx.page, frames);
      if (!next) {
        return { pass: false, detail: `Failed to advance from Page ${pageNum} to Page ${pageNum + 1}` };
      }
      frames = next;
    }
  }
  return { pass: true, detail: 'Displayed all 4 pages individually and centered with rendition:spread=none' };
}

async function checkFxlPageSpreadCenter(ctx) {
  const init = await ensureFxlSettled(ctx);
  if (!init.ok) return init.result;

  if (init.frames.length !== 1 || !init.frames[0].text.includes('Page 1')) {
    return {
      pass: false,
      detail: `Expected single centered Page 1, got ${init.frames.length} frame(s)`,
    };
  }
  const centered = isHorizontallyCentered(init.frames[0].box, init.hostBox);
  if (!centered.ok) {
    return {
      pass: false,
      detail: `Page 1 with page-spread-center was not horizontally centered (diff=${centered.diff.toFixed(1)}px)`,
    };
  }
  const spread2 = await advanceFxlSpread(ctx.page, init.frames);
  if (!spread2 || spread2.length !== 2) {
    return {
      pass: false,
      detail: `Expected Page 2-3 synthetic spread after centered Page 1, got ${spread2?.length ?? 0} frame(s)`,
    };
  }
  return {
    pass: true,
    detail: `Page 1 rendered centered (diff=${centered.diff.toFixed(1)}px) followed by 2-page spread`,
  };
}

async function checkFxlPageSpreadLeft(ctx) {
  const init = await ensureFxlSettled(ctx);
  if (!init.ok) return init.result;

  const spread2 = await advanceFxlSpread(ctx.page, init.frames);
  if (!spread2 || spread2.length < 1) {
    return { pass: false, detail: 'Failed to advance to Page 2 spread' };
  }
  const page2 = spread2.find((f) => f.text.includes('Page 2'));
  if (!page2) {
    return { pass: false, detail: 'Page 2 not visible in second spread' };
  }
  const hostCenter = init.hostBox.x + init.hostBox.width / 2;
  const page2Center = page2.box.x + page2.box.width / 2;
  if (page2Center >= hostCenter) {
    return {
      pass: false,
      detail: `Expected Page 2 (page-spread-left) on left half (center=${page2Center.toFixed(1)} < hostCenter=${hostCenter.toFixed(1)})`,
    };
  }
  if (spread2.length === 2) {
    const flush = isFlushSpreadPair(spread2[0], spread2[1]);
    if (!flush.ok) {
      return { pass: false, detail: `Spread frames not flush (gap=${flush.gap.toFixed(1)}px)` };
    }
  }
  return {
    pass: true,
    detail: `Page 2 (page-spread-left) rendered on left side of spread (center=${page2Center.toFixed(1)} < hostCenter=${hostCenter.toFixed(1)})`,
  };
}

async function checkFxlPageSpreadRight(ctx) {
  const init = await ensureFxlSettled(ctx);
  if (!init.ok) return init.result;

  if (init.frames.length !== 1 || !init.frames[0].text.includes('Page 1')) {
    return { pass: false, detail: `Expected Page 1 alone on right side of first spread, got ${init.frames.length} frame(s)` };
  }
  const hostCenter = init.hostBox.x + init.hostBox.width / 2;
  const page1Center = init.frames[0].box.x + init.frames[0].box.width / 2;
  if (page1Center <= hostCenter || init.frames[0].box.x < hostCenter - 2) {
    return {
      pass: false,
      detail: `Expected Page 1 (page-spread-right) on right half (x=${init.frames[0].box.x.toFixed(1)}, center=${page1Center.toFixed(1)}, hostCenter=${hostCenter.toFixed(1)})`,
    };
  }
  return {
    pass: true,
    detail: `Page 1 (page-spread-right) rendered on right side of spread (x=${init.frames[0].box.x.toFixed(1)}, hostCenter=${hostCenter.toFixed(1)})`,
  };
}

async function checkFxlPageSpreadCombined(ctx) {
  const init = await ensureFxlSettled(ctx);
  if (!init.ok) return init.result;

  const spread2 = await advanceFxlSpread(ctx.page, init.frames);
  if (!spread2 || spread2.length !== 2) {
    return {
      pass: false,
      detail: `Expected Page 2 (left) + Page 3 (right) synthetic spread, got ${spread2?.length ?? 0} frame(s)`,
    };
  }
  if (!spread2[0].text.includes('Page 2') || !spread2[1].text.includes('Page 3')) {
    return {
      pass: false,
      detail: `Expected Page 2 left and Page 3 right, got "${spread2[0].text.slice(0, 25)}" and "${spread2[1].text.slice(0, 25)}"`,
    };
  }
  const flush = isFlushSpreadPair(spread2[0], spread2[1]);
  if (!flush.ok) {
    return { pass: false, detail: `Combined spread frames not flush (gap=${flush.gap.toFixed(1)}px)` };
  }
  return {
    pass: true,
    detail: `Page 2 (page-spread-left) and Page 3 (page-spread-right) paired in flush synthetic spread (gap=${flush.gap.toFixed(1)}px)`,
  };
}

async function checkFxlPageSpreadBreak(ctx) {
  const init = await ensureFxlSettled(ctx);
  if (!init.ok) return init.result;

  if (init.frames.length !== 2) {
    return {
      pass: false,
      detail: `Expected initial 2-page spread (Page 1 + Page 2) overriding CSS page-break-before, got ${init.frames.length} frame(s)`,
    };
  }
  if (!init.frames[0].text.includes('left hand side') || !init.frames[1].text.includes('Page 2')) {
    return { pass: false, detail: 'First spread did not pair Page 1 (left) with Page 2 (right)' };
  }
  const flush1 = isFlushSpreadPair(init.frames[0], init.frames[1]);
  if (!flush1.ok) {
    return { pass: false, detail: `First spread not flush (gap=${flush1.gap.toFixed(1)}px)` };
  }

  const spread2 = await advanceFxlSpread(ctx.page, init.frames);
  if (!spread2 || spread2.length !== 2) {
    return {
      pass: false,
      detail: `Expected second 2-page spread (Page 3 + Page 4), got ${spread2?.length ?? 0} frame(s)`,
    };
  }
  if (!spread2[0].text.includes('Page 3') || !spread2[1].text.includes('Page 4')) {
    return { pass: false, detail: 'Second spread did not pair Page 3 (left) with Page 4 (right)' };
  }
  const flush2 = isFlushSpreadPair(spread2[0], spread2[1]);
  if (!flush2.ok) {
    return { pass: false, detail: `Second spread not flush (gap=${flush2.gap.toFixed(1)}px)` };
  }
  return {
    pass: true,
    detail: `Rendered two flush synthetic spreads (Page 1+2, Page 3+4) ignoring CSS page-break-before`,
  };
}

async function checkFxlXhtmlIcbClipped(ctx, { checkSecondPage = false } = {}) {
  const init = await ensureFxlSettled(ctx);
  if (!init.ok) return init.result;

  const verifyClippedFrame = async (frameInfo, label) => {
    if (frameInfo.innerWidth !== 900 || frameInfo.innerHeight !== 600) {
      return {
        pass: false,
        detail: `${label}: expected 900x600 ICB, got ${frameInfo.innerWidth}x${frameInfo.innerHeight}`,
      };
    }
    const png = await screenshotBox(ctx.page, frameInfo.box);
    const red = countMatchingPixels(png, isRedPixel);
    if (red.matches > 0) {
      return {
        pass: false,
        detail: `${label}: red overflow outside 900x600 ICB was not clipped (${red.matches} red pixels visible)`,
      };
    }
    return { pass: true };
  };

  const p1Res = await verifyClippedFrame(init.frames[0], 'Page 1');
  if (!p1Res.pass) return p1Res;

  if (checkSecondPage) {
    const spread2 = await advanceFxlSpread(ctx.page, init.frames);
    if (!spread2 || spread2.length === 0) {
      return { pass: false, detail: 'Failed to advance to Page 2 for ICB clipping check' };
    }
    const p2Res = await verifyClippedFrame(spread2[0], 'Page 2');
    if (!p2Res.pass) return p2Res;
    return { pass: true, detail: 'Page 1 and Page 2 both clipped to 900x600 ICB with 0 red overflow pixels' };
  }

  return { pass: true, detail: 'Page 1 clipped to 900x600 ICB with 0 red overflow pixels' };
}

async function checkFxlXhtmlIcbMulti(ctx) {
  const init = await ensureFxlSettled(ctx);
  if (!init.ok) return init.result;

  const p1 = init.frames[0];
  if (p1.innerWidth !== 900 || p1.innerHeight !== 600) {
    return { pass: false, detail: `Page 1 expected 900x600 ICB, got ${p1.innerWidth}x${p1.innerHeight}` };
  }
  const png1 = await screenshotBox(ctx.page, p1.box);
  const red1 = countMatchingPixels(png1, isRedPixel);
  if (red1.matches > 0) {
    return { pass: false, detail: `Page 1 (900x600) showed ${red1.matches} unclipped red pixels` };
  }

  const spread2 = await advanceFxlSpread(ctx.page, init.frames);
  if (!spread2 || spread2.length === 0) {
    return { pass: false, detail: 'Failed to advance to Page 2 (1400x600 ICB)' };
  }
  const p2 = spread2[0];
  if (p2.innerWidth !== 1400 || p2.innerHeight !== 600) {
    return { pass: false, detail: `Page 2 expected 1400x600 ICB, got ${p2.innerWidth}x${p2.innerHeight}` };
  }
  const png2 = await screenshotBox(ctx.page, p2.box);
  const red2 = countMatchingPixels(png2, isRedPixel);
  if (red2.matches < 500) {
    return {
      pass: false,
      detail: `Page 2 (1400x600) did not reveal expected red overflow band (${red2.matches} red pixels)`,
    };
  }
  return {
    pass: true,
    detail: `Page 1 (900x600) had 0 red pixels; Page 2 (1400x600) exposed ${red2.matches} red pixels`,
  };
}

async function checkFxlXhtmlIcbSameTwoPages(ctx) {
  const init = await ensureFxlSettled(ctx);
  if (!init.ok) return init.result;

  const p1 = init.frames[0];
  if (p1.innerWidth !== 1000 || p1.innerHeight !== 600) {
    return { pass: false, detail: `Page 1 expected 1000x600 ICB, got ${p1.innerWidth}x${p1.innerHeight}` };
  }
  const red1 = countMatchingPixels(await screenshotBox(ctx.page, p1.box), isRedPixel);
  if (red1.matches < 500) {
    return { pass: false, detail: `Page 1 expected visible red band in 1000x600 ICB (got ${red1.matches} red pixels)` };
  }

  const spread2 = await advanceFxlSpread(ctx.page, init.frames);
  if (!spread2 || spread2.length === 0) {
    return { pass: false, detail: 'Failed to advance to Page 2' };
  }
  const p2 = spread2[0];
  if (p2.innerWidth !== 1000 || p2.innerHeight !== 600) {
    return { pass: false, detail: `Page 2 expected 1000x600 ICB matching Page 1, got ${p2.innerWidth}x${p2.innerHeight}` };
  }
  if (Math.abs(p1.box.width - p2.box.width) > 1.5 || Math.abs(p1.box.height - p2.box.height) > 1.5) {
    return {
      pass: false,
      detail: `Page 2 rendered box (${p2.box.width.toFixed(1)}x${p2.box.height.toFixed(1)}) differed from Page 1 (${p1.box.width.toFixed(1)}x${p1.box.height.toFixed(1)})`,
    };
  }
  const red2 = countMatchingPixels(await screenshotBox(ctx.page, p2.box), isRedPixel);
  if (red2.matches < 500) {
    return { pass: false, detail: `Page 2 expected visible red band matching Page 1 (got ${red2.matches} red pixels)` };
  }
  return {
    pass: true,
    detail: `Page 1 and Page 2 rendered identically at 1000x600 ICB (${red1.matches} and ${red2.matches} red pixels)`,
  };
}

async function checkFxlSvgIcbMulti(ctx) {
  const init = await ensureFxlSettled(ctx);
  if (!init.ok) return init.result;

  const spread2 = await advanceFxlSpread(ctx.page, init.frames);
  if (!spread2 || spread2.length === 0) {
    return { pass: false, detail: 'Failed to advance to Page 2 (900x600 SVG)' };
  }
  const p2 = spread2[0];
  if (p2.innerWidth !== 900 || p2.innerHeight !== 600) {
    return { pass: false, detail: `Page 2 SVG expected 900x600 ICB, got ${p2.innerWidth}x${p2.innerHeight}` };
  }
  const png2 = await screenshotBox(ctx.page, p2.box);
  const red2 = countMatchingPixels(png2, isRedPixel);
  const green2 = countMatchingPixels(png2, isGreenStarPixel);
  if (red2.matches < 500 || green2.matches > 0) {
    return {
      pass: false,
      detail: `Page 2 SVG (900x600) expected solid red with 0 green star pixels (red=${red2.matches}, green=${green2.matches})`,
    };
  }

  const spread3 = await advanceFxlSpread(ctx.page, spread2);
  if (!spread3 || spread3.length === 0) {
    return { pass: false, detail: 'Failed to advance to Page 3 (1200x600 SVG)' };
  }
  const p3 = spread3[0];
  if (p3.innerWidth !== 1200 || p3.innerHeight !== 600) {
    return { pass: false, detail: `Page 3 SVG expected 1200x600 ICB, got ${p3.innerWidth}x${p3.innerHeight}` };
  }
  const png3 = await screenshotBox(ctx.page, p3.box);
  const red3 = countMatchingPixels(png3, isRedPixel);
  const green3 = countMatchingPixels(png3, isGreenStarPixel);
  if (red3.matches < 500 || green3.matches < 50) {
    return {
      pass: false,
      detail: `Page 3 SVG (1200x600) expected red rect plus green star band (red=${red3.matches}, green=${green3.matches})`,
    };
  }
  return {
    pass: true,
    detail: `SVG ICB clipped Page 2 (900x600, green=0) and revealed Page 3 star band (1200x600, green=${green3.matches})`,
  };
}

async function checkFxlXhtmlIcbDeviceSizes(ctx) {
  const init = await ensureFxlSettled(ctx);
  if (!init.ok) return init.result;

  const p1 = init.frames[0];
  if (
    Math.abs(p1.innerWidth - Math.round(init.hostBox.width)) > 2 ||
    Math.abs(p1.innerHeight - Math.round(init.hostBox.height)) > 2
  ) {
    return {
      pass: false,
      detail: `Initial device-width/device-height ICB (${p1.innerWidth}x${p1.innerHeight}) did not match host (${Math.round(init.hostBox.width)}x${Math.round(init.hostBox.height)})`,
    };
  }

  // Expand viewport height above 600px so the 1000x1000 red .solid layer extends past the 900x600 .pattern layer.
  await ctx.page.setViewportSize({ width: 1280, height: 1100 });
  const taller = await pollUntil(async () => {
    const newHost = await getFxlHostBox(ctx.page);
    const frames = await getFxlVisibleFrames(ctx.page);
    if (!newHost || frames.length === 0) return null;
    const f = frames[0];
    if (
      f.innerHeight > 650 &&
      Math.abs(f.innerWidth - Math.round(newHost.width)) <= 2 &&
      Math.abs(f.innerHeight - Math.round(newHost.height)) <= 2
    ) {
      return { host: newHost, frame: f };
    }
    return null;
  }, 4000);
  if (!taller) {
    const newHost = await getFxlHostBox(ctx.page);
    const frames = await getFxlVisibleFrames(ctx.page);
    const f = frames[0];
    return {
      pass: false,
      detail: `Frame did not resize vertically with host viewport (initial=${p1.innerWidth}x${p1.innerHeight}, after=${f?.innerWidth}x${f?.innerHeight}, host=${Math.round(newHost?.width ?? 0)}x${Math.round(newHost?.height ?? 0)})`,
    };
  }
  const redTall = await pollUntil(async () => {
    const frames = await getFxlVisibleFrames(ctx.page);
    if (frames.length === 0) return null;
    const png = await screenshotBox(ctx.page, frames[0].box);
    const red = countMatchingPixels(png, isRedPixel);
    return red.matches >= 500 ? red : null;
  }, 3000);
  if (!redTall) {
    const pngTall = await screenshotBox(ctx.page, taller.frame.box);
    const actualRed = countMatchingPixels(pngTall, isRedPixel);
    return {
      pass: false,
      detail: `Expected visible red overflow band on tall device-sized ICB (${taller.frame.innerWidth}x${taller.frame.innerHeight}), got ${actualRed.matches} red pixels`,
    };
  }

  // Narrow viewport width and height to verify horizontal + vertical ResizeObserver reactivity.
  await ctx.page.setViewportSize({ width: 600, height: 700 });
  const narrower = await pollUntil(async () => {
    const newHost = await getFxlHostBox(ctx.page);
    const frames = await getFxlVisibleFrames(ctx.page);
    if (!newHost || frames.length === 0) return null;
    const f = frames[0];
    if (
      f.innerWidth !== p1.innerWidth &&
      Math.abs(f.innerWidth - Math.round(newHost.width)) <= 2 &&
      Math.abs(f.innerHeight - Math.round(newHost.height)) <= 2
    ) {
      return { host: newHost, frame: f };
    }
    return null;
  }, 4000);
  if (!narrower) {
    const newHost = await getFxlHostBox(ctx.page);
    const frames = await getFxlVisibleFrames(ctx.page);
    const f = frames[0];
    return {
      pass: false,
      detail: `Frame did not resize horizontally with host viewport (initial=${p1.innerWidth}x${p1.innerHeight}, after=${f?.innerWidth}x${f?.innerHeight}, host=${Math.round(newHost?.width ?? 0)}x${Math.round(newHost?.height ?? 0)})`,
    };
  }
  return {
    pass: true,
    detail: `Resolved device-width/device-height to ${p1.innerWidth}x${p1.innerHeight}, expanded to ${taller.frame.innerWidth}x${taller.frame.innerHeight} (${redTall.matches} red pixels), and resized to ${narrower.frame.innerWidth}x${narrower.frame.innerHeight}`,
  };
}

async function checkFxlEmbeddedImages(ctx, { mode }) {
  const init = await ensureFxlSettled(ctx);
  if (!init.ok) return init.result;

  if (init.frames.length !== 1) {
    return { pass: false, detail: `Expected single centered Title page, got ${init.frames.length} frame(s)` };
  }
  const centered = isHorizontallyCentered(init.frames[0].box, init.hostBox);
  if (!centered.ok) {
    return { pass: false, detail: `Title page was not centered (diff=${centered.diff.toFixed(1)}px)` };
  }
  const titleImg = await pollUntil(async () => {
    const res = await init.frames[0].frame
      .evaluate(() => {
        const img = document.querySelector('img');
        if (!img) return null;
        return { complete: img.complete, naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight };
      })
      .catch(() => null);
    return res && res.complete && res.naturalWidth > 0 && res.naturalHeight > 0 ? res : null;
  }, 4000);
  if (!titleImg) {
    return { pass: false, detail: 'Title page embedded <img> did not load with non-zero natural dimensions' };
  }

  const spread2 = await advanceFxlSpread(ctx.page, init.frames);
  if (!spread2 || spread2.length !== 2) {
    return { pass: false, detail: `Expected 2-page spread (A + B), got ${spread2?.length ?? 0} frame(s)` };
  }
  const flush = isFlushSpreadPair(spread2[0], spread2[1]);
  if (!flush.ok) {
    return { pass: false, detail: `Spread A + B not flush (gap=${flush.gap.toFixed(1)}px)` };
  }

  for (let i = 0; i < 2; i += 1) {
    const frameInfo = spread2[i];
    if (mode === 'xhtml') {
      const img = await pollUntil(async () => {
        const res = await frameInfo.frame
          .evaluate(() => {
            const el = document.querySelector('img');
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return {
              complete: el.complete,
              naturalWidth: el.naturalWidth,
              naturalHeight: el.naturalHeight,
              width: r.width,
              height: r.height,
            };
          })
          .catch(() => null);
        return res && res.complete && res.naturalWidth > 0 && res.naturalHeight > 0 && res.width > 0 && res.height > 0
          ? res
          : null;
      }, 4000);
      if (!img) {
        return { pass: false, detail: `Spread page ${i + 1} embedded <img> did not load` };
      }
    } else {
      const svgImg = await pollUntil(async () => {
        const res = await frameInfo.frame
          .evaluate(() => {
            const img = document.querySelector('svg image');
            if (!img) return null;
            const href =
              img.getAttribute('href') ||
              img.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ||
              img.getAttribute('xlink:href') ||
              '';
            const r = img.getBoundingClientRect();
            return { href, width: r.width, height: r.height };
          })
          .catch(() => null);
        return res && res.href.startsWith('blob:') && res.width > 0 && res.height > 0 ? res : null;
      }, 4000);
      if (!svgImg) {
        return { pass: false, detail: `Spread SVG page ${i + 1} embedded <image> did not resolve or render` };
      }
      const png = await screenshotBox(ctx.page, frameInfo.box);
      const painted = countMatchingPixels(png, isNonWhitePixel);
      if (painted.matches < 500) {
        return {
          pass: false,
          detail: `Spread SVG page ${i + 1} rendered blank/unpainted (${painted.matches} non-white pixels)`,
        };
      }
    }
  }

  return {
    pass: true,
    detail: `Rendered centered Title (${titleImg.naturalWidth}x${titleImg.naturalHeight}) and flush 2-page ${mode.toUpperCase()} embedded-image spread`,
  };
}

async function inspectWrappedSpineRasterFrame(page, frameInfo, label) {
  const inspected = await pollUntil(async () => {
    const res = await frameInfo.frame
      .evaluate(() => {
        const cspMeta = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
        const csp = cspMeta?.getAttribute('content') ?? '';
        const img = document.querySelector('img');
        const text = (document.body?.textContent ?? '').trim();
        if (!img) {
          return {
            hasImg: false,
            csp,
            rootLocalName: document.documentElement?.localName ?? '',
            text,
          };
        }
        const rect = img.getBoundingClientRect();
        return {
          hasImg: true,
          csp,
          rootLocalName: document.documentElement?.localName ?? '',
          text,
          src: img.getAttribute('src') ?? '',
          complete: img.complete,
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
          width: rect.width,
          height: rect.height,
        };
      })
      .catch(() => null);
    if (!res || !res.hasImg) return null;
    if (!res.complete || res.naturalWidth <= 0 || res.naturalHeight <= 0 || res.width <= 0 || res.height <= 0) {
      return null;
    }
    return res;
  }, 4000);

  if (!inspected) {
    return {
      ok: false,
      result: { pass: false, detail: `${label} did not render a loaded wrapped spine <img> with non-zero natural dimensions` },
    };
  }
  if (inspected.rootLocalName !== 'html') {
    return {
      ok: false,
      result: { pass: false, detail: `${label} was not wrapped in an XHTML document (root=${inspected.rootLocalName})` },
    };
  }
  if (
    !inspected.csp.includes("default-src 'none'") ||
    !inspected.csp.includes("script-src 'none'") ||
    !inspected.csp.includes('img-src blob: data:') ||
    !inspected.csp.includes('style-src blob:')
  ) {
    return {
      ok: false,
      result: { pass: false, detail: `${label} missing STRICT_EPUB_CSP meta tag (got "${inspected.csp}")` },
    };
  }
  if (!inspected.src.startsWith('blob:')) {
    return {
      ok: false,
      result: { pass: false, detail: `${label} <img> src was not a blob: URL (got "${inspected.src}")` },
    };
  }
  if (inspected.text.length > 0) {
    return {
      ok: false,
      result: { pass: false, detail: `${label} rendered unexpected fallback text ("${inspected.text.slice(0, 60)}")` },
    };
  }
  if (
    Math.abs(frameInfo.innerWidth - inspected.naturalWidth) > 2 ||
    Math.abs(frameInfo.innerHeight - inspected.naturalHeight) > 2
  ) {
    return {
      ok: false,
      result: {
        pass: false,
        detail: `${label} viewport (${frameInfo.innerWidth}x${frameInfo.innerHeight}) did not match image natural size (${inspected.naturalWidth}x${inspected.naturalHeight})`,
      },
    };
  }

  const png = await screenshotBox(page, frameInfo.box);
  const painted = countMatchingPixels(png, isNonWhitePixel);
  if (painted.matches < 500) {
    return {
      ok: false,
      result: {
        pass: false,
        detail: `${label} rendered blank/unpainted (${painted.matches} non-white pixels)`,
      },
    };
  }

  return { ok: true, inspected };
}

async function checkFxlImagesInSpine(ctx) {
  const init = await ensureFxlSettled(ctx);
  if (!init.ok) return init.result;

  if (init.frames.length !== 1) {
    return { pass: false, detail: `Expected single Title spine image frame, got ${init.frames.length} frame(s)` };
  }
  const titleCheck = await inspectWrappedSpineRasterFrame(ctx.page, init.frames[0], 'Title spine image');
  if (!titleCheck.ok) return titleCheck.result;

  const spread2 = await advanceFxlSpread(ctx.page, init.frames);
  if (!spread2 || spread2.length !== 2) {
    return { pass: false, detail: `Expected 2-page spine image spread (A + B), got ${spread2?.length ?? 0} frame(s)` };
  }
  const flush = isFlushSpreadPair(spread2[0], spread2[1]);
  if (!flush.ok) {
    return { pass: false, detail: `Spine image spread A + B not flush (gap=${flush.gap.toFixed(1)}px)` };
  }

  const pageA = await inspectWrappedSpineRasterFrame(ctx.page, spread2[0], 'Spine image A');
  if (!pageA.ok) return pageA.result;
  const pageB = await inspectWrappedSpineRasterFrame(ctx.page, spread2[1], 'Spine image B');
  if (!pageB.ok) return pageB.result;

  return {
    pass: true,
    detail: `Rendered CSP-wrapped spine PNG Title (${titleCheck.inspected.naturalWidth}x${titleCheck.inspected.naturalHeight}) and flush A+B spread (${pageA.inspected.naturalWidth}x${pageA.inspected.naturalHeight}, ${pageB.inspected.naturalWidth}x${pageB.inspected.naturalHeight})`,
  };
}

async function checkFxlImagesMixed(ctx) {
  const init = await ensureFxlSettled(ctx);
  if (!init.ok) return init.result;

  if (init.frames.length !== 1) {
    return { pass: false, detail: `Expected single centered XHTML Title page, got ${init.frames.length} frame(s)` };
  }
  const centered = isHorizontallyCentered(init.frames[0].box, init.hostBox);
  if (!centered.ok) {
    return { pass: false, detail: `Title page was not centered (diff=${centered.diff.toFixed(1)}px)` };
  }

  const checkEmbeddedImg = async (frameInfo, label) => {
    const img = await pollUntil(async () => {
      const res = await frameInfo.frame
        .evaluate(() => {
          const el = document.querySelector('img');
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return {
            complete: el.complete,
            naturalWidth: el.naturalWidth,
            naturalHeight: el.naturalHeight,
            width: r.width,
            height: r.height,
          };
        })
        .catch(() => null);
      return res && res.complete && res.naturalWidth > 0 && res.naturalHeight > 0 && res.width > 0 && res.height > 0
        ? res
        : null;
    }, 4000);
    if (!img) {
      return { ok: false, result: { pass: false, detail: `${label} embedded <img> did not load` } };
    }
    return { ok: true, img };
  };

  const titleImg = await checkEmbeddedImg(init.frames[0], 'Title XHTML page');
  if (!titleImg.ok) return titleImg.result;

  // Spread 2: XHTML A + B
  const spreadAB = await advanceFxlSpread(ctx.page, init.frames);
  if (!spreadAB || spreadAB.length !== 2) {
    return { pass: false, detail: `Expected 2-page XHTML spread (A + B), got ${spreadAB?.length ?? 0} frame(s)` };
  }
  const flushAB = isFlushSpreadPair(spreadAB[0], spreadAB[1]);
  if (!flushAB.ok) {
    return { pass: false, detail: `XHTML spread A + B not flush (gap=${flushAB.gap.toFixed(1)}px)` };
  }
  for (let i = 0; i < 2; i += 1) {
    const res = await checkEmbeddedImg(spreadAB[i], `XHTML spread page ${i === 0 ? 'A' : 'B'}`);
    if (!res.ok) return res.result;
  }

  // Spread 3: Direct spine PNG C + D
  const spreadCD = await advanceFxlSpread(ctx.page, spreadAB);
  if (!spreadCD || spreadCD.length !== 2) {
    return { pass: false, detail: `Expected 2-page direct spine PNG spread (C + D), got ${spreadCD?.length ?? 0} frame(s)` };
  }
  const flushCD = isFlushSpreadPair(spreadCD[0], spreadCD[1]);
  if (!flushCD.ok) {
    return { pass: false, detail: `Direct spine PNG spread C + D not flush (gap=${flushCD.gap.toFixed(1)}px)` };
  }
  const pageC = await inspectWrappedSpineRasterFrame(ctx.page, spreadCD[0], 'Direct spine image C');
  if (!pageC.ok) return pageC.result;
  const pageD = await inspectWrappedSpineRasterFrame(ctx.page, spreadCD[1], 'Direct spine image D');
  if (!pageD.ok) return pageD.result;

  // Spread 4: XHTML E + F (confirms seamless continuation after spine PNGs)
  const spreadEF = await advanceFxlSpread(ctx.page, spreadCD);
  if (!spreadEF || spreadEF.length !== 2) {
    return { pass: false, detail: `Expected 2-page XHTML spread (E + F) after spine PNGs, got ${spreadEF?.length ?? 0} frame(s)` };
  }
  const flushEF = isFlushSpreadPair(spreadEF[0], spreadEF[1]);
  if (!flushEF.ok) {
    return { pass: false, detail: `XHTML spread E + F not flush (gap=${flushEF.gap.toFixed(1)}px)` };
  }
  for (let i = 0; i < 2; i += 1) {
    const res = await checkEmbeddedImg(spreadEF[i], `XHTML spread page ${i === 0 ? 'E' : 'F'}`);
    if (!res.ok) return res.result;
  }

  return {
    pass: true,
    detail: `Rendered mixed XHTML (Title, A+B, E+F) and CSP-wrapped direct spine PNG spread C+D (${pageC.inspected.naturalWidth}x${pageC.inspected.naturalHeight}, ${pageD.inspected.naturalWidth}x${pageD.inspected.naturalHeight})`,
  };
}

async function getFxlStageTransform(page) {
  return page.evaluate(() => {
    const el = document.querySelector('foliate-fxl');
    if (!el) return null;
    const style = window.getComputedStyle(el);
    return {
      transform: style.transform || 'none',
    };
  });
}

function parseTransformRotationDegrees(transform) {
  if (!transform || transform === 'none') return 0;
  const match = /^matrix\(\s*([^,]+),\s*([^,]+),\s*([^,]+),\s*([^,]+),/.exec(transform.trim());
  if (!match) return null;
  const a = Number.parseFloat(match[1]);
  const b = Number.parseFloat(match[2]);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  const deg = Math.round((Math.atan2(b, a) * 180) / Math.PI);
  return ((deg % 360) + 360) % 360;
}

function isFrameWithinBox(frameBox, containerBox, tolerance = 2) {
  return (
    frameBox.x >= containerBox.x - tolerance &&
    frameBox.y >= containerBox.y - tolerance &&
    frameBox.x + frameBox.width <= containerBox.x + containerBox.width + tolerance &&
    frameBox.y + frameBox.height <= containerBox.y + containerBox.height + tolerance
  );
}

async function checkFxlOrientationDefault(ctx) {
  const init = await ensureFxlSettled(ctx);
  if (!init.ok) return init.result;

  const landscapeStage = await getFxlStageTransform(ctx.page);
  const landscapeDeg = parseTransformRotationDegrees(landscapeStage?.transform);
  if (landscapeDeg !== 0) {
    return {
      pass: false,
      detail: `Expected unrotated stage in landscape for default/auto orientation, got transform=${landscapeStage?.transform ?? 'null'}`,
    };
  }
  const landscapeFrame = init.frames[0];
  const expectedRatio = landscapeFrame.innerWidth / landscapeFrame.innerHeight;
  const landscapeRatio = landscapeFrame.box.width / landscapeFrame.box.height;
  if (
    landscapeFrame.innerWidth !== 900 ||
    landscapeFrame.innerHeight !== 600 ||
    landscapeFrame.box.width <= landscapeFrame.box.height ||
    Math.abs(landscapeRatio - expectedRatio) > 0.08
  ) {
    return {
      pass: false,
      detail: `Expected upright 900x600 frame in landscape, got ICB ${landscapeFrame.innerWidth}x${landscapeFrame.innerHeight} box ${Math.round(landscapeFrame.box.width)}x${Math.round(landscapeFrame.box.height)}`,
    };
  }
  if (!isFrameWithinBox(landscapeFrame.box, init.hostBox)) {
    return {
      pass: false,
      detail: `Fixed-layout frame clipped outside host box in landscape`,
    };
  }

  await ctx.page.setViewportSize({ width: 600, height: 1000 });
  let lastPortraitState = null;
  const settledPortraitState = await pollUntil(async () => {
    const stage = await getFxlStageTransform(ctx.page);
    const hostBox = await getFxlHostBox(ctx.page);
    const frames = await getFxlVisibleFrames(ctx.page);
    if (!stage || !hostBox || frames.length === 0) return null;
    if (hostBox.height <= hostBox.width) return null;
    const frame = frames[0];
    if (frame.innerWidth !== 900 || frame.innerHeight !== 600) return null;
    const state = { stage, hostBox, frame };
    lastPortraitState = state;
    if (!isFrameWithinBox(frame.box, hostBox)) return null;
    return state;
  }, 4000);
  const portraitState = settledPortraitState ?? lastPortraitState;
  if (!portraitState) {
    return { pass: false, detail: 'Fixed-layout frame did not render in portrait (600x1000) for default/auto orientation' };
  }

  const portraitDeg = parseTransformRotationDegrees(portraitState.stage.transform);
  if (portraitDeg !== 0) {
    return {
      pass: false,
      detail: `Expected unrotated stage in portrait for default/auto orientation, got transform=${portraitState.stage.transform}`,
    };
  }
  const portraitFrame = portraitState.frame;
  const portraitRatio = portraitFrame.box.width / portraitFrame.box.height;
  if (
    portraitFrame.box.width <= portraitFrame.box.height ||
    Math.abs(portraitRatio - expectedRatio) > 0.08
  ) {
    return {
      pass: false,
      detail: `Expected upright frame geometry in portrait for default/auto orientation, got box ${Math.round(portraitFrame.box.width)}x${Math.round(portraitFrame.box.height)}`,
    };
  }
  if (!isFrameWithinBox(portraitFrame.box, portraitState.hostBox)) {
    return {
      pass: false,
      detail: `Fixed-layout frame clipped outside host box in portrait`,
    };
  }

  return {
    pass: true,
    detail: `Rendered default/auto fixed-layout book upright (0deg) in landscape (${Math.round(landscapeFrame.box.width)}x${Math.round(landscapeFrame.box.height)}) and portrait (${Math.round(portraitFrame.box.width)}x${Math.round(portraitFrame.box.height)})`,
  };
}

async function checkFxlOrientationLandscape(ctx) {
  const init = await ensureFxlSettled(ctx);
  if (!init.ok) return init.result;

  const initialStage = await getFxlStageTransform(ctx.page);
  const initialDeg = parseTransformRotationDegrees(initialStage?.transform);
  if (initialDeg !== 0) {
    return {
      pass: false,
      detail: `Expected unrotated stage in landscape (1280x800), got transform=${initialStage?.transform ?? 'null'}`,
    };
  }
  const initialFrame = init.frames[0];
  const expectedRatio = initialFrame.innerWidth / initialFrame.innerHeight;
  const initialRatio = initialFrame.box.width / initialFrame.box.height;
  if (
    initialFrame.innerWidth !== 900 ||
    initialFrame.innerHeight !== 600 ||
    initialFrame.box.width <= initialFrame.box.height ||
    Math.abs(initialRatio - expectedRatio) > 0.08
  ) {
    return {
      pass: false,
      detail: `Expected upright 900x600 frame in landscape (1280x800), got ICB ${initialFrame.innerWidth}x${initialFrame.innerHeight} box ${Math.round(initialFrame.box.width)}x${Math.round(initialFrame.box.height)}`,
    };
  }

  // Switch to portrait viewport: stage must rotate 90deg with swapped visual dimensions and no clipping
  await ctx.page.setViewportSize({ width: 600, height: 1000 });
  const rotatedState = await pollUntil(async () => {
    const stage = await getFxlStageTransform(ctx.page);
    const hostBox = await getFxlHostBox(ctx.page);
    const frames = await getFxlVisibleFrames(ctx.page);
    if (!stage || !hostBox || frames.length === 0) return null;
    const deg = parseTransformRotationDegrees(stage.transform);
    const frame = frames[0];
    if (deg !== 90 && deg !== 270) return null;
    if (frame.innerWidth !== 900 || frame.innerHeight !== 600) return null;
    if (frame.box.height <= frame.box.width) return null;
    return { deg, transform: stage.transform, hostBox, frame };
  }, 4000);
  if (!rotatedState) {
    return {
      pass: false,
      detail: 'Expected 90deg rotated stage with swapped visual dimensions (height > width) in portrait viewport (600x1000)',
    };
  }

  const rotatedRatio = rotatedState.frame.box.height / rotatedState.frame.box.width;
  if (Math.abs(rotatedRatio - expectedRatio) > 0.08) {
    return {
      pass: false,
      detail: `Expected swapped visual aspect ratio ~${expectedRatio.toFixed(2)} in portrait, got ${rotatedRatio.toFixed(2)} (${Math.round(rotatedState.frame.box.width)}x${Math.round(rotatedState.frame.box.height)})`,
    };
  }
  if (!isFrameWithinBox(rotatedState.frame.box, rotatedState.hostBox)) {
    return {
      pass: false,
      detail: `Rotated fixed-layout frame (${Math.round(rotatedState.frame.box.x)},${Math.round(rotatedState.frame.box.y)} ${Math.round(rotatedState.frame.box.width)}x${Math.round(rotatedState.frame.box.height)}) clipped outside host box (${Math.round(rotatedState.hostBox.x)},${Math.round(rotatedState.hostBox.y)} ${Math.round(rotatedState.hostBox.width)}x${Math.round(rotatedState.hostBox.height)})`,
    };
  }
  const viewportBox = { x: 0, y: 0, width: 600, height: 1000 };
  if (!isFrameWithinBox(rotatedState.frame.box, viewportBox)) {
    return {
      pass: false,
      detail: `Rotated fixed-layout frame overflowed 600x1000 viewport`,
    };
  }

  // Rotate back to landscape viewport: stage must return to unrotated upright geometry
  await ctx.page.setViewportSize({ width: 1280, height: 800 });
  const restoredState = await pollUntil(async () => {
    const stage = await getFxlStageTransform(ctx.page);
    const frames = await getFxlVisibleFrames(ctx.page);
    if (!stage || frames.length === 0) return null;
    const deg = parseTransformRotationDegrees(stage.transform);
    const frame = frames[0];
    if (deg !== 0) return null;
    if (frame.box.width <= frame.box.height) return null;
    return { frame };
  }, 4000);
  if (!restoredState) {
    return {
      pass: false,
      detail: 'Fixed-layout stage did not restore unrotated upright geometry after resizing back to landscape (1280x800)',
    };
  }

  return {
    pass: true,
    detail: `Rendered landscape fixed-layout upright in 1280x800 (${Math.round(initialFrame.box.width)}x${Math.round(initialFrame.box.height)}), rotated ${rotatedState.deg}deg with swapped box (${Math.round(rotatedState.frame.box.width)}x${Math.round(rotatedState.frame.box.height)}) in 600x1000, and restored upright in 1280x800`,
  };
}

async function checkFxlViewportMetaProp(ctx) {
  const init = await ensureFxlSettled(ctx);
  if (!init.ok) return init.result;

  const page1 = init.frames[0];
  if (page1.innerWidth !== 900 || page1.innerHeight !== 600) {
    return { pass: false, detail: `Page 1 expected 900x600 ICB, got ${page1.innerWidth}x${page1.innerHeight}` };
  }
  const baseWidth = page1.box.width;
  const baseHeight = page1.box.height;

  const verifySameScale = (frames, label) => {
    for (const f of frames) {
      if (f.innerWidth !== 900 || f.innerHeight !== 600) {
        return `${label} expected 900x600 ICB, got ${f.innerWidth}x${f.innerHeight}`;
      }
      if (Math.abs(f.box.width - baseWidth) > 2 || Math.abs(f.box.height - baseHeight) > 2) {
        return `${label} rendered at ${f.box.width.toFixed(1)}x${f.box.height.toFixed(1)}, expected ~${baseWidth.toFixed(1)}x${baseHeight.toFixed(1)}`;
      }
    }
    return null;
  };

  // Spread 2: Page 2 (initial-scale=5) and Page 3 (user-scalable=no)
  const spread2 = await advanceFxlSpread(ctx.page, init.frames);
  if (!spread2 || spread2.length < 2) {
    return { pass: false, detail: `Expected Page 2 + Page 3 spread, got ${spread2?.length ?? 0} frame(s)` };
  }
  const spread2Err = verifySameScale(spread2, 'Page 2/3');
  if (spread2Err) return { pass: false, detail: spread2Err };

  // Spread 3: Page 4 (maximum-scale=1.1)
  const spread3 = await advanceFxlSpread(ctx.page, spread2);
  if (!spread3 || spread3.length < 1) {
    return { pass: false, detail: 'Expected Page 4 spread after advancing from Page 2/3' };
  }
  const spread3Err = verifySameScale(spread3, 'Page 4');
  if (spread3Err) return { pass: false, detail: spread3Err };

  const getZoomAttr = () => ctx.page.evaluate(() => document.querySelector('foliate-fxl')?.getAttribute('zoom') ?? null);

  if ((await getZoomAttr()) !== 'fit-page') {
    return { pass: false, detail: `Expected initial <foliate-fxl zoom="fit-page">, got "${await getZoomAttr()}"` };
  }

  // Click Zoom in -> zoom="1.25" (exceeding maximum-scale=1.1) and iframe visibly enlarges
  await ctx.page.locator('#fxl-zoom-in').click();
  const zoomedIn = await pollUntil(async () => {
    const z = await getZoomAttr();
    const frames = await getFxlVisibleFrames(ctx.page);
    if (z === '1.25' && frames.length >= 1 && frames[0].box.width > baseWidth + 20) {
      return { z, width: frames[0].box.width };
    }
    return null;
  }, 4000);
  if (!zoomedIn) {
    const z = await getZoomAttr();
    const frames = await getFxlVisibleFrames(ctx.page);
    return {
      pass: false,
      detail: `Zoom in did not enlarge Page 4 (zoom="${z}", width=${frames[0]?.box.width.toFixed(1) ?? 'n/a'} vs base ${baseWidth.toFixed(1)})`,
    };
  }

  // Click Zoom out -> zoom="1" and iframe visibly shrinks from zoomed-in size
  await ctx.page.locator('#fxl-zoom-out').click();
  const zoomedOut = await pollUntil(async () => {
    const z = await getZoomAttr();
    const frames = await getFxlVisibleFrames(ctx.page);
    if (z === '1' && frames.length >= 1 && frames[0].box.width < zoomedIn.width - 20) {
      return { z, width: frames[0].box.width };
    }
    return null;
  }, 4000);
  if (!zoomedOut) {
    const z = await getZoomAttr();
    const frames = await getFxlVisibleFrames(ctx.page);
    return {
      pass: false,
      detail: `Zoom out did not shrink Page 4 (zoom="${z}", width=${frames[0]?.box.width.toFixed(1) ?? 'n/a'} vs zoomedIn ${zoomedIn.width.toFixed(1)})`,
    };
  }

  // Click Fit page reset -> zoom="fit-page" and iframe returns to base fit-page width
  await ctx.page.locator('#fxl-zoom-reset').click();
  const resetZoom = await pollUntil(async () => {
    const z = await getZoomAttr();
    const frames = await getFxlVisibleFrames(ctx.page);
    if (z === 'fit-page' && frames.length >= 1 && Math.abs(frames[0].box.width - baseWidth) <= 2) {
      return { z, width: frames[0].box.width };
    }
    return null;
  }, 4000);
  if (!resetZoom) {
    const z = await getZoomAttr();
    const frames = await getFxlVisibleFrames(ctx.page);
    return {
      pass: false,
      detail: `Reset zoom did not restore fit-page (zoom="${z}", width=${frames[0]?.box.width.toFixed(1) ?? 'n/a'} vs base ${baseWidth.toFixed(1)})`,
    };
  }

  return {
    pass: true,
    detail: `All 4 pages rendered at uniform 900x600 (${baseWidth.toFixed(0)}px), and zoom in (${zoomedIn.width.toFixed(0)}px), zoom out (${zoomedOut.width.toFixed(0)}px), and fit-page reset (${resetZoom.width.toFixed(0)}px) scaled unobstructed`,
  };
}

/**
 * Ordered registry of automated W3C EPUB 3 checks.
 * Every entry here must also be documented in `docs/TEST_SUITES.md`.
 */
export const W3C_CHECKS = [
  // --- Content Documents (cnt) ---
  {
    id: 'cnt-xhtml-support',
    group: 'cnt',
    description: 'Verifies an XHTML spine content document renders its expected body text inside the chapter frame.',
    run: (ctx) => checkOpensWithExpectedText(ctx, 'Test passes if you see this.'),
  },
  {
    id: 'cnt-svg-embedded',
    group: 'cnt',
    description:
      'Verifies an inline `<svg>` embedded in an XHTML document renders its `.fil0` `<path>` graphics with non-zero geometry, red fill, and visible painted pixels.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const info = await settled.frame.evaluate(() => {
        const svg = document.querySelector('svg');
        if (!svg) return null;
        const r = svg.getBoundingClientRect();
        const paths = [...svg.querySelectorAll('path.fil0')].map((p) => {
          const pr = p.getBoundingClientRect();
          return {
            width: pr.width,
            height: pr.height,
            fill: getComputedStyle(p).fill,
          };
        });
        return { width: r.width, height: r.height, paths };
      });
      if (
        !info ||
        info.width <= 0 ||
        info.height <= 0 ||
        info.paths.length < 2 ||
        info.paths.some((p) => p.width <= 0 || p.height <= 0 || p.fill !== 'rgb(255, 0, 0)')
      ) {
        return { pass: false, detail: `Inline SVG graphics or styles not rendered (${JSON.stringify(info)})` };
      }
      const painted = await screenshotDiffsWhenStyleOverridden(
        settled.frame,
        'body',
        'svg',
        'visibility',
        'hidden',
      );
      if (!painted.found || !painted.differs) {
        return { pass: false, detail: 'Inline SVG rendered identical pixels to visibility: hidden' };
      }
      return {
        pass: true,
        detail: `Inline SVG rendered ${info.paths.length} red paths (${Math.round(info.width)}x${Math.round(info.height)}px) with visible pixels`,
      };
    },
  },
  {
    id: 'cnt-svg-support',
    group: 'cnt',
    description:
      'Verifies a standalone SVG spine content document (`content_001.svg`) renders an `<svg>` (either as document root or inside a SEC-02 CSP XHTML wrapper) with graphics elements and non-zero dimensions.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const info = await settled.frame.evaluate(() => {
        const root = document.documentElement;
        if (!root) {
          return { isSvg: false, wrapped: false, hasGraphics: false, width: 0, height: 0 };
        }
        let svg = null;
        let wrapped = false;
        const rootTag = root.tagName.toLowerCase();
        if (rootTag === 'svg') {
          svg = root;
        } else if (rootTag === 'html') {
          const headMetas = document.head ? Array.from(document.head.querySelectorAll('meta[http-equiv]')) : [];
          const hasCspMeta = headMetas.some(
            (meta) => (meta.getAttribute('http-equiv') ?? '').trim().toLowerCase() === 'content-security-policy',
          );
          const bodyChildren = document.body ? Array.from(document.body.children) : [];
          if (hasCspMeta && bodyChildren.length === 1 && bodyChildren[0].tagName.toLowerCase() === 'svg') {
            svg = bodyChildren[0];
            wrapped = true;
          }
        }
        if (!svg) {
          return { isSvg: false, wrapped, hasGraphics: false, width: 0, height: 0 };
        }
        const hasGraphics = Boolean(
          svg.querySelector('path, rect, circle, ellipse, line, polyline, polygon, text, image, use'),
        );
        const r = svg.getBoundingClientRect();
        return { isSvg: true, wrapped, hasGraphics, width: r.width, height: r.height };
      });
      if (!info.isSvg || !info.hasGraphics || info.width <= 0 || info.height <= 0) {
        return { pass: false, detail: `Standalone SVG spine document did not render (${JSON.stringify(info)})` };
      }
      const prefix = info.wrapped ? 'XHTML-wrapped standalone SVG' : 'Standalone SVG';
      return { pass: true, detail: `${prefix} rendered (${Math.round(info.width)}x${Math.round(info.height)}px)` };
    },
  },
  {
    id: 'cnt-svg-css',
    group: 'cnt',
    description: 'Verifies CSS rules inside a standalone SVG spine document apply computed fill/stroke styles to `.fil0`.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const styled = await settled.frame.evaluate(() => {
        const target = document.querySelector('.fil0');
        if (!target) return null;
        const cs = getComputedStyle(target);
        return { fill: cs.fill, stroke: cs.stroke };
      });
      if (!styled || !styled.fill.includes('#star') || styled.stroke !== 'rgb(0, 128, 0)') {
        return { pass: false, detail: `SVG CSS not applied (${JSON.stringify(styled)})` };
      }
      return { pass: true, detail: `SVG CSS applied (fill=${styled.fill}, stroke=${styled.stroke})` };
    },
  },
  {
    id: 'cnt-svg-css-inclusion',
    group: 'cnt',
    description: 'Verifies XHTML `<style>` CSS rules apply to an inline `<svg>` element (`.fil0` receives `#star` fill and green stroke).',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const styled = await settled.frame.evaluate(() => {
        const target = document.querySelector('svg .fil0');
        if (!target) return null;
        const cs = getComputedStyle(target);
        return { fill: cs.fill, stroke: cs.stroke };
      });
      if (!styled || !styled.fill.includes('#star') || styled.stroke !== 'rgb(0, 128, 0)') {
        return { pass: false, detail: `Inline SVG CSS not applied (${JSON.stringify(styled)})` };
      }
      return { pass: true, detail: `Inline SVG CSS applied (fill=${styled.fill}, stroke=${styled.stroke})` };
    },
  },
  {
    id: 'cnt-svg-css-reference',
    group: 'cnt',
    description: 'Verifies an `<img src="img/001.svg">` referenced SVG renders solid green on canvas and remains isolated from host XHTML `.fil0` CSS rules.',
    run: async (ctx) => {
      const imgResult = await checkImageLoads(ctx, 'img');
      if (!imgResult.pass) return imgResult;
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const pixels = await settled.frame.evaluate(() => {
        const img = document.querySelector('img');
        if (!img || !img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
          return { ok: false, reason: 'Loaded <img> element not found' };
        }
        const width = Math.min(img.naturalWidth, 160);
        const height = Math.max(1, Math.round((img.naturalHeight / img.naturalWidth) * width));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d');
        if (!context) {
          return { ok: false, reason: 'Could not acquire 2D canvas context' };
        }
        try {
          context.drawImage(img, 0, 0, width, height);
          const data = context.getImageData(0, 0, width, height).data;
          let totalPainted = 0;
          let solidGreen = 0;
          let semiGreen = 0;
          for (let i = 0; i < data.length; i += 4) {
            const r = data[i];
            const g = data[i + 1];
            const b = data[i + 2];
            const a = data[i + 3];
            if (a === 0) continue;
            totalPainted += 1;
            const isGreenHue = g > r + 40 && g > b + 40;
            if (isGreenHue && a >= 250) {
              solidGreen += 1;
            } else if (isGreenHue && a < 250) {
              semiGreen += 1;
            }
          }
          return { ok: true, totalPainted, solidGreen, semiGreen };
        } catch (err) {
          return {
            ok: false,
            reason: `Canvas pixel sampling failed: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
      });
      if (!pixels || !pixels.ok) {
        return { pass: false, detail: pixels?.reason || 'Failed to sample rendered SVG pixels' };
      }
      if (pixels.totalPainted === 0) {
        return { pass: false, detail: 'Referenced SVG rendered no visible pixels on canvas' };
      }
      const solidRatio = pixels.solidGreen / pixels.totalPainted;
      if (pixels.solidGreen === 0 || solidRatio < 0.5) {
        return {
          pass: false,
          detail: `Referenced SVG pixels do not show solid green isolation (solidGreen=${pixels.solidGreen}, semiGreen=${pixels.semiGreen}, totalPainted=${pixels.totalPainted})`,
        };
      }
      return {
        pass: true,
        detail: `${imgResult.detail} (solid green canvas pixels ${pixels.solidGreen}/${pixels.totalPainted}, isolated from host CSS)`,
      };
    },
  },
  {
    id: 'cnt-mathml-support',
    group: 'cnt',
    description: 'Verifies Presentation MathML `<math>` and `<msup>` render with superscript `<mn>` raised above base `<mi>`.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const metrics = await settled.frame.evaluate(() => {
        const math = document.querySelector('math');
        const msup = document.querySelector('msup');
        const mi = msup?.querySelector('mi');
        const mn = msup?.querySelector('mn');
        if (!math || !msup || !mi || !mn) return null;
        const mathRect = math.getBoundingClientRect();
        const miRect = mi.getBoundingClientRect();
        const mnRect = mn.getBoundingClientRect();
        return {
          ns: math.namespaceURI,
          mathW: mathRect.width,
          mathH: mathRect.height,
          mnTop: mnRect.top,
          miTop: miRect.top,
        };
      });
      if (
        !metrics ||
        metrics.ns !== 'http://www.w3.org/1998/Math/MathML' ||
        metrics.mathW <= 0 ||
        metrics.mathH <= 0 ||
        !(metrics.mnTop < metrics.miTop)
      ) {
        return { pass: false, detail: `MathML superscript layout failed (${JSON.stringify(metrics)})` };
      }
      return {
        pass: true,
        detail: `MathML rendered (${Math.round(metrics.mathW)}x${Math.round(metrics.mathH)}px, sup.top=${Math.round(metrics.mnTop)} < base.top=${Math.round(metrics.miTop)})`,
      };
    },
  },
  {
    id: 'cnt-css-fonts_ot',
    group: 'cnt',
    description: 'Verifies OpenType (`.otf`) `@font-face` loads via `document.fonts` and applies to `.font-opentype`.',
    run: (ctx) => checkFontFaceLoads(ctx, 'Franky Toys', '.font-opentype'),
  },
  {
    id: 'cnt-css-fonts_tt',
    group: 'cnt',
    description: 'Verifies TrueType (`.ttf`) `@font-face` loads via `document.fonts` and applies to `.font-truetype`.',
    run: (ctx) => checkFontFaceLoads(ctx, 'Lobster', '.font-truetype'),
  },
  {
    id: 'cnt-css-fonts_woff',
    group: 'cnt',
    description: 'Verifies WOFF (`.woff`) `@font-face` loads via `document.fonts` and applies to `.font-woff`.',
    run: (ctx) => checkFontFaceLoads(ctx, 'Pacifico', '.font-woff'),
  },
  {
    id: 'cnt-css-fonts_woff2',
    group: 'cnt',
    description: 'Verifies WOFF2 (`.woff2`) `@font-face` loads via `document.fonts` and applies to `.font-woff2`.',
    run: (ctx) => checkFontFaceLoads(ctx, 'Macondo', '.font-woff2'),
  },

  // --- EPUB Prefixed CSS (css) ---
  {
    id: 'css-epub-line-break',
    group: 'css',
    description:
      'Verifies `-epub-line-break` (`auto`, `loose`, `normal`, `strict`) updates line breaks around `々` and `ぁ` with zero horizontal viewport overflow.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }

      const inspectLineBreak = async (frame) =>
        frame.evaluate(() => {
          const docClientW = document.documentElement.clientWidth;
          const docScrollW = document.documentElement.scrollWidth;
          const inspectParagraph = (sel) => {
            const p = document.querySelector(sel);
            if (!p) return null;
            const pb = p.getBoundingClientRect();
            const lines = [];
            const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
            let node;
            while ((node = walker.nextNode())) {
              const text = node.textContent ?? '';
              for (let i = 0; i < text.length; i += 1) {
                const range = document.createRange();
                range.setStart(node, i);
                range.setEnd(node, i + 1);
                const rc = range.getBoundingClientRect();
                if (rc.width === 0 && rc.height === 0) continue;
                let line = lines.find((l) => Math.abs(l.top - rc.top) <= 4);
                if (!line) {
                  line = { top: rc.top, chars: '' };
                  lines.push(line);
                }
                line.chars += text[i];
              }
            }
            return {
              width: pb.width,
              right: pb.right,
              overflow: pb.right > docClientW + 1,
              lines: lines.map((l) => l.chars),
            };
          };

          const autoP = document.querySelector('p.auto');
          let tenCharWidth = 160;
          if (autoP) {
            const walker = document.createTreeWalker(autoP, NodeFilter.SHOW_TEXT);
            let node;
            while ((node = walker.nextNode())) {
              const txt = node.textContent ?? '';
              const idx = txt.indexOf('そこは湖のほとりで木');
              if (idx !== -1) {
                const r = document.createRange();
                r.setStart(node, idx);
                r.setEnd(node, idx + 10);
                const w = r.getBoundingClientRect().width;
                if (w > 0) tenCharWidth = w;
                break;
              }
            }
          }

          return {
            docClientW,
            docScrollW,
            docOverflow: docScrollW > docClientW + 1,
            tenCharWidth,
            auto: inspectParagraph('p.auto'),
            loose: inspectParagraph('p.loose'),
            normal: inspectParagraph('p.normal'),
            strict: inspectParagraph('p.strict'),
          };
        });

      const initial = await inspectLineBreak(settled.frame);
      if (!initial.auto || !initial.loose || !initial.normal || !initial.strict) {
        return { pass: false, detail: 'Missing one or more line-break test paragraphs' };
      }
      if (
        initial.docOverflow ||
        initial.auto.overflow ||
        initial.loose.overflow ||
        initial.normal.overflow ||
        initial.strict.overflow
      ) {
        return {
          pass: false,
          detail: `Horizontal overflow at initial viewport (${JSON.stringify({
            docClientW: initial.docClientW,
            docScrollW: initial.docScrollW,
          })})`,
        };
      }

      const startsWithChar = (lines, ch) => lines.some((line) => line.startsWith(ch));
      const endsWithForbidden = (lines) => lines.some((line) => line.endsWith('々') || line.endsWith('ぁ'));
      const satisfiesWrapping = (res) => {
        if (!res.auto || !res.loose || !res.normal || !res.strict) return false;
        if (
          res.docOverflow ||
          res.auto.overflow ||
          res.loose.overflow ||
          res.normal.overflow ||
          res.strict.overflow
        ) {
          return false;
        }
        const modes = [res.auto, res.loose, res.normal, res.strict];
        if (modes.some((m) => m.lines.length < 4 || endsWithForbidden(m.lines))) {
          return false;
        }
        return (
          startsWithChar(res.loose.lines, '々') &&
          !startsWithChar(res.normal.lines, '々') &&
          !startsWithChar(res.strict.lines, '々') &&
          startsWithChar(res.auto.lines, 'ぁ') &&
          startsWithChar(res.loose.lines, 'ぁ') &&
          startsWithChar(res.normal.lines, 'ぁ') &&
          !startsWithChar(res.strict.lines, 'ぁ')
        );
      };

      if (satisfiesWrapping(initial)) {
        return { pass: true, detail: 'Verified -epub-line-break wrapping around 々 and ぁ with zero overflow' };
      }

      const originalViewport = ctx.page.viewportSize?.() ?? { width: 1280, height: 800 };
      const chromeDelta = Math.max(0, originalViewport.width - initial.docClientW);
      const targetWidth = Math.max(
        220,
        Math.min(480, Math.round(initial.tenCharWidth + chromeDelta + 86)),
      );
      const candidateWidths = [...new Set([targetWidth, 280, targetWidth - 15, targetWidth + 15, 270, 290])]
        .map((w) => Math.max(220, Math.min(480, w)));

      let lastRes = initial;
      try {
        if (typeof ctx.page.setViewportSize === 'function') {
          for (const width of candidateWidths) {
            await ctx.page.setViewportSize({ width, height: originalViewport.height });
            await ctx.page.waitForTimeout(150);
            const activeFrame =
              ctx.page.frames().find((f) => f.url().startsWith('blob:')) ?? settled.frame;
            lastRes = await inspectLineBreak(activeFrame);
            if (satisfiesWrapping(lastRes)) {
              return {
                pass: true,
                detail: `Verified -epub-line-break wrapping around 々 and ぁ at viewport width ${width}px with zero overflow`,
              };
            }
          }
        }
      } finally {
        if (typeof ctx.page.setViewportSize === 'function') {
          await ctx.page.setViewportSize(originalViewport).catch(() => undefined);
        }
      }

      return {
        pass: false,
        detail: `Line-break geometry mismatch (${JSON.stringify({
          docOverflow: lastRes.docOverflow,
          auto: lastRes.auto?.lines,
          loose: lastRes.loose?.lines,
          normal: lastRes.normal?.lines,
          strict: lastRes.strict?.lines,
        })})`,
      };
    },
  },
  {
    id: 'css-epub-text-align-last',
    group: 'css',
    description:
      'Verifies `-epub-text-align-last` (`auto`, `start`, `end`, `left`, `right`, `center`, `justify`) via last-line bounding box geometry against its container.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const res = await settled.frame.evaluate(() => {
        const paragraphs = [...document.querySelectorAll('p')];
        const measureLastLine = (needle) => {
          const p = paragraphs.find((el) => (el.textContent ?? '').includes(needle));
          if (!p) return null;
          const pb = p.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(p);
          const rects = [...range.getClientRects()].filter((rc) => rc.width > 0 && rc.height > 0);
          if (rects.length === 0) return null;
          const distinctTops = [];
          for (const rc of rects) {
            if (!distinctTops.some((t) => Math.abs(t - rc.top) <= 4)) {
              distinctTops.push(rc.top);
            }
          }
          const maxTop = Math.max(...rects.map((rc) => rc.top));
          const lastLineRects = rects.filter((rc) => Math.abs(rc.top - maxTop) <= 4);
          const lastLeft = Math.min(...lastLineRects.map((rc) => rc.left));
          const lastRight = Math.max(...lastLineRects.map((rc) => rc.right));
          return {
            lines: distinctTops.length,
            containerWidth: pb.width,
            lastWidth: lastRight - lastLeft,
            leftGap: lastLeft - pb.left,
            rightGap: pb.right - lastRight,
          };
        };
        return {
          auto: measureLastLine('Alice was beginning'),
          start: measureLastLine('So she was considering'),
          end: measureLastLine('There was nothing so very remarkable'),
          left: measureLastLine('Alice started to her feet'),
          right: measureLastLine('The rabbit-hole went straight on'),
          center: measureLastLine('Either the well was very deep'),
          justify: measureLastLine('She took down a jar'),
        };
      });

      const isLeftAligned = (m) => Boolean(m && m.lines >= 2 && m.leftGap <= 4 && m.rightGap > 20);
      const isRightAligned = (m) => Boolean(m && m.lines >= 2 && m.rightGap <= 4 && m.leftGap > 20);
      const isCentered = (m) =>
        Boolean(m && m.lines >= 2 && Math.abs(m.leftGap - m.rightGap) <= 6 && m.leftGap > 20 && m.rightGap > 20);
      const isJustified = (m) =>
        Boolean(m && m.lines >= 2 && m.leftGap <= 4 && m.rightGap <= 4 && m.lastWidth >= m.containerWidth - 8);

      if (
        !isLeftAligned(res.auto) ||
        !isLeftAligned(res.start) ||
        !isLeftAligned(res.end) ||
        !isLeftAligned(res.left) ||
        !isRightAligned(res.right) ||
        !isCentered(res.center) ||
        !isJustified(res.justify)
      ) {
        return { pass: false, detail: `Last-line alignment geometry mismatch (${JSON.stringify(res)})` };
      }
      return {
        pass: true,
        detail: 'Verified last-line bounding box alignment for all 7 -epub-text-align-last modes',
      };
    },
  },
  {
    id: 'css-epub-text-combine-horizontal',
    group: 'css',
    description:
      'Verifies `-epub-text-combine-horizontal` and legacy `-epub-text-combine` render combined digit pairs horizontally within a single vertical character advance.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const res = await settled.frame.evaluate(() => {
        const measureSpans = (sel) =>
          [...document.querySelectorAll(sel)].map((el) => {
            const box = el.getBoundingClientRect();
            const textNode = el.firstChild;
            let d0 = null;
            let d1 = null;
            if (textNode && textNode.nodeType === Node.TEXT_NODE && (textNode.textContent?.length ?? 0) >= 2) {
              const r0 = document.createRange();
              r0.setStart(textNode, 0);
              r0.setEnd(textNode, 1);
              const b0 = r0.getBoundingClientRect();
              d0 = { x: b0.x, y: b0.y, width: b0.width, height: b0.height };

              const r1 = document.createRange();
              r1.setStart(textNode, 1);
              r1.setEnd(textNode, 2);
              const b1 = r1.getBoundingClientRect();
              d1 = { x: b1.x, y: b1.y, width: b1.width, height: b1.height };
            }
            return { width: box.width, height: box.height, d0, d1 };
          });

        return {
          horizNone: measureSpans('.epub-text-combine-horizontal-none'),
          horizAll: measureSpans('.epub-text-combine-horizontal-all'),
          legacyNone: measureSpans('.epub-text-combine-none'),
          legacyHoriz: measureSpans('.epub-text-combine-horizontal'),
        };
      });

      const isUncombinedVertical = (spans) =>
        spans.length >= 1 &&
        spans.every(
          (s) =>
            s.width > 0 &&
            s.height > s.width * 2 &&
            s.d0 &&
            s.d1 &&
            s.d1.y > s.d0.y + 1 &&
            Math.abs(s.d1.x - s.d0.x) <= 2,
        );

      const isCombinedHorizontal = (spans, refHeight) =>
        spans.length >= 3 &&
        spans.every(
          (s) =>
            s.width > 0 &&
            s.height > 0 &&
            s.height <= s.width * 1.25 &&
            s.height < refHeight * 0.5 &&
            s.d0 &&
            s.d1 &&
            s.d1.x > s.d0.x + 1 &&
            Math.abs(s.d1.y - s.d0.y) <= 2,
        );

      if (
        !isUncombinedVertical(res.horizNone) ||
        !isUncombinedVertical(res.legacyNone) ||
        !isCombinedHorizontal(res.horizAll, res.horizNone[0].height) ||
        !isCombinedHorizontal(res.legacyHoriz, res.legacyNone[0].height)
      ) {
        return { pass: false, detail: `Text-combine geometry mismatch (${JSON.stringify(res)})` };
      }
      return {
        pass: true,
        detail: 'Verified combined digit spans render horizontally within a single vertical character advance',
      };
    },
  },
  {
    id: 'css-epub-text-emphasis',
    group: 'css',
    description:
      'Verifies `-epub-text-emphasis-style`, `-color`, and `-position` paint visible emphasis marks, blue color, and under/left/right placement via screenshot comparison against property-off references.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }

      const sec1Checks = [
        ['.emphasis-filled-dot', 'text-emphasis-style', 'none'],
        ['.emphasis-filled-circle', 'text-emphasis-style', 'none'],
        ['.emphasis-filled-double-circle', 'text-emphasis-style', 'none'],
        ['.emphasis-filled-triangle', 'text-emphasis-style', 'none'],
        ['.emphasis-filled-sesame', 'text-emphasis-style', 'none'],
        ['.emphasis-a', 'text-emphasis-style', 'none'],
        ['.emphasis-open-dot', 'text-emphasis-style', 'none'],
        ['.emphasis-filled-dot-blue', 'text-emphasis-color', 'currentColor'],
        ['.emphasis-filled-dot-under', 'text-emphasis-position', 'over'],
      ];

      for (const [sel, prop, offVal] of sec1Checks) {
        const cmp = await screenshotDiffsWhenStyleOverridden(
          settled.frame,
          `p:has(${sel})`,
          sel,
          prop,
          offVal,
        );
        if (!cmp.found || !cmp.differs) {
          return {
            pass: false,
            detail: `Section 1 text-emphasis rendered output did not differ when ${sel} ${prop} was overridden to "${offVal}"`,
          };
        }
      }

      await ctx.page.locator('#next-section').click({ timeout: 4000 });
      const frame2 = await waitForChapterFrameWithText(ctx.page, 'forces from the rest of the Greeks', 5000);
      if (!frame2) {
        return { pass: false, detail: 'Section 2 of css-epub-text-emphasis did not render' };
      }
      const sec2Style = await screenshotDiffsWhenStyleOverridden(
        frame2,
        'p:has(.emphasis-filled-dot-over-left)',
        '.emphasis-filled-dot-over-left',
        'text-emphasis-style',
        'none',
      );
      const sec2Pos = await screenshotDiffsWhenStyleOverridden(
        frame2,
        'p:has(.emphasis-filled-dot-over-left)',
        '.emphasis-filled-dot-over-left',
        'text-emphasis-position',
        'over right',
      );
      if (!sec2Style.found || !sec2Style.differs || !sec2Pos.found || !sec2Pos.differs) {
        return { pass: false, detail: 'Section 2 vertical-lr over-left text-emphasis did not differ from reference' };
      }

      await ctx.page.locator('#next-section').click({ timeout: 4000 });
      const frame3 = await waitForChapterFrameWithText(ctx.page, 'right of the text next page', 5000);
      if (!frame3) {
        return { pass: false, detail: 'Section 3 of css-epub-text-emphasis did not render' };
      }
      await ctx.page.locator('#next-section').click({ timeout: 4000 });
      const frame4 = await waitForChapterFrameWithText(ctx.page, 'supplicates Jupiter', 5000);
      if (!frame4) {
        return { pass: false, detail: 'Section 4 of css-epub-text-emphasis did not render' };
      }
      const sec4Style = await screenshotDiffsWhenStyleOverridden(
        frame4,
        'p:has(.emphasis-filled-dot-over-right)',
        '.emphasis-filled-dot-over-right',
        'text-emphasis-style',
        'none',
      );
      const sec4Pos = await screenshotDiffsWhenStyleOverridden(
        frame4,
        'p:has(.emphasis-filled-dot-over-right)',
        '.emphasis-filled-dot-over-right',
        'text-emphasis-position',
        'over left',
      );
      if (!sec4Style.found || !sec4Style.differs || !sec4Pos.found || !sec4Pos.differs) {
        return { pass: false, detail: 'Section 4 vertical-rl over-right text-emphasis did not differ from reference' };
      }

      return {
        pass: true,
        detail: 'Verified -epub-text-emphasis style, blue color, and under/left/right rendered pixels against property-off references',
      };
    },
  },
  {
    id: 'css-epub-text-orientation',
    group: 'css',
    description:
      'Verifies `-epub-text-orientation` (`mixed`, `upright`, `sideways`, `sideways-right`) via vertical-rl Range geometry and screenshot comparison against `mixed`.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }

      await ctx.page.locator('#next-section').click({ timeout: 4000 });
      const frame2 = await waitForChapterFrameWithText(ctx.page, 'This test passes if the English text appears', 5000);
      if (!frame2) {
        return { pass: false, detail: 'Section 2 of css-epub-text-orientation did not render' };
      }

      const geom = await frame2.evaluate(() => {
        const measure = (sel) => {
          const p = document.querySelector(sel);
          const node = p?.firstChild;
          if (!p || !node || node.nodeType !== Node.TEXT_NODE) return null;
          const txt = node.textContent ?? '';
          const enIdx = txt.indexOf('This test passes');
          const jpIdx = txt.indexOf('これはテストです');
          if (enIdx < 0 || jpIdx < 0) return null;
          const rEn = document.createRange();
          rEn.setStart(node, enIdx);
          rEn.setEnd(node, enIdx + 16);
          const rJp = document.createRange();
          rJp.setStart(node, jpIdx);
          rJp.setEnd(node, jpIdx + 8);
          const bEn = rEn.getBoundingClientRect();
          const bJp = rJp.getBoundingClientRect();
          return { enH: bEn.height, enW: bEn.width, jpH: bJp.height, jpW: bJp.width };
        };
        return {
          mixed: measure('.text-orientation-mixed'),
          upright: measure('.text-orientation-upright'),
          sideways: measure('.text-orientation-sideways'),
          sidewaysRight: measure('.text-orientation-sideways-right'),
        };
      });

      if (
        !geom.mixed ||
        !geom.upright ||
        !geom.sideways ||
        !geom.sidewaysRight ||
        geom.mixed.enH <= 0 ||
        geom.upright.enH < geom.mixed.enH * 1.8 ||
        Math.abs(geom.sideways.enH - geom.mixed.enH) > 4 ||
        Math.abs(geom.sideways.jpH - geom.mixed.jpH) < 4 ||
        Math.abs(geom.sidewaysRight.jpH - geom.sideways.jpH) > 2 ||
        Math.abs(geom.sidewaysRight.enH - geom.sideways.enH) > 2
      ) {
        return { pass: false, detail: `Text-orientation geometry mismatch (${JSON.stringify(geom)})` };
      }

      const uprightDiff = await screenshotDiffsWhenStyleOverridden(
        frame2,
        '.text-orientation-upright',
        '.text-orientation-upright',
        'text-orientation',
        'mixed',
      );
      const sidewaysDiff = await screenshotDiffsWhenStyleOverridden(
        frame2,
        '.text-orientation-sideways',
        '.text-orientation-sideways',
        'text-orientation',
        'mixed',
      );
      if (!uprightDiff.found || !uprightDiff.differs || !sidewaysDiff.found || !sidewaysDiff.differs) {
        return {
          pass: false,
          detail: 'Text-orientation upright/sideways screenshots did not differ from text-orientation: mixed',
        };
      }

      return {
        pass: true,
        detail: `Verified -epub-text-orientation geometry and screenshots (upright enH=${geom.upright.enH.toFixed(1)} vs mixed ${geom.mixed.enH.toFixed(1)}, sideways jpH=${geom.sideways.jpH.toFixed(1)} vs mixed ${geom.mixed.jpH.toFixed(1)})`,
      };
    },
  },
  {
    id: 'css-epub-text-underline-position',
    group: 'css',
    description:
      'Verifies `-epub-text-underline-position` (`auto`, `under`, `under left`, `under right`) alters rendered underline placement across horizontal and vertical sections via screenshot comparison.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }

      const sec1 = await screenshotDiffsWhenStyleOverridden(
        settled.frame,
        '.underline',
        ':root',
        'text-underline-position',
        'under',
      );
      if (!sec1.found || !sec1.differs) {
        return { pass: false, detail: 'Section 1 auto underline did not differ from text-underline-position: under' };
      }

      await ctx.page.locator('#next-section').click({ timeout: 4000 });
      const frame2 = await waitForChapterFrameWithText(ctx.page, 'sits below the descenders', 5000);
      if (!frame2) {
        return { pass: false, detail: 'Section 2 of css-epub-text-underline-position did not render' };
      }
      const sec2 = await screenshotDiffsWhenStyleOverridden(
        frame2,
        '.underline',
        ':root',
        'text-underline-position',
        'auto',
      );
      if (!sec2.found || !sec2.differs) {
        return { pass: false, detail: 'Section 2 under underline did not differ from text-underline-position: auto' };
      }

      await ctx.page.locator('#next-section').click({ timeout: 4000 });
      const frame3 = await waitForChapterFrameWithText(ctx.page, '或日の暮方の事である。', 5000);
      if (!frame3) {
        return { pass: false, detail: 'Section 3 of css-epub-text-underline-position did not render' };
      }
      const sec3 = await screenshotDiffsWhenStyleOverridden(
        frame3,
        '.underline',
        ':root',
        'text-underline-position',
        'under right',
      );
      if (!sec3.found || !sec3.differs) {
        return { pass: false, detail: 'Section 3 under-left underline did not differ from under-right' };
      }

      await ctx.page.locator('#next-section').click({ timeout: 4000 });
      const frame4 = await waitForChapterFrameWithText(ctx.page, 'right of the text next page', 5000);
      if (!frame4) {
        return { pass: false, detail: 'Section 4 of css-epub-text-underline-position did not render' };
      }
      await ctx.page.locator('#next-section').click({ timeout: 4000 });
      const frame5 = await waitForChapterFrameWithText(ctx.page, '羅生門の下で雨やみを待っていた。', 5000);
      if (!frame5) {
        return { pass: false, detail: 'Section 5 of css-epub-text-underline-position did not render' };
      }
      const sec5 = await screenshotDiffsWhenStyleOverridden(
        frame5,
        '.underline',
        ':root',
        'text-underline-position',
        'under left',
      );
      if (!sec5.found || !sec5.differs) {
        return { pass: false, detail: 'Section 5 under-right underline did not differ from under-left' };
      }

      return {
        pass: true,
        detail: 'Verified -epub-text-underline-position rendered placement across auto, under, under-left, and under-right',
      };
    },
  },
  {
    id: 'css-epub-text-transform',
    group: 'css',
    description:
      'Verifies `text-transform: -epub-fullwidth` renders Latin characters (`123456abcdef`) with full-width character advance in vertical mode.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const res = await settled.frame.evaluate(() => {
        const target = [...document.querySelectorAll('p')].find((p) =>
          (p.textContent ?? '').includes('123456abcdef'),
        );
        if (!target) return null;
        let cjkNode = null;
        let latinNode = null;
        const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
          const text = node.textContent ?? '';
          if (text.includes('これはテストです')) cjkNode = node;
          if (text.includes('123456abcdef')) latinNode = node;
        }
        if (!cjkNode || !latinNode) return null;

        const cjkRange = document.createRange();
        cjkRange.selectNodeContents(cjkNode);
        const cjkRect = cjkRange.getBoundingClientRect();

        const latinRange = document.createRange();
        latinRange.selectNodeContents(latinNode);
        const latinRect = latinRange.getBoundingClientRect();

        const r0 = document.createRange();
        r0.setStart(cjkNode, 0);
        r0.setEnd(cjkNode, 1);
        const c0 = r0.getBoundingClientRect();

        const r4 = document.createRange();
        r4.setStart(cjkNode, 4);
        r4.setEnd(cjkNode, 5);
        const c4 = r4.getBoundingClientRect();

        const cjkLen = (cjkNode.textContent ?? '').trim().length;
        const latinLen = (latinNode.textContent ?? '').trim().length;
        return {
          verticalProgression: c4.y > c0.y + 4 && Math.abs(c4.x - c0.x) <= 4,
          cjkWidth: cjkRect.width,
          cjkHeight: cjkRect.height,
          cjkPerChar: cjkLen > 0 ? cjkRect.height / cjkLen : 0,
          latinWidth: latinRect.width,
          latinHeight: latinRect.height,
          latinPerChar: latinLen > 0 ? latinRect.height / latinLen : 0,
        };
      });

      if (
        !res ||
        !res.verticalProgression ||
        res.cjkHeight <= res.cjkWidth ||
        res.latinHeight <= res.latinWidth ||
        res.cjkPerChar <= 0 ||
        res.latinPerChar < res.cjkPerChar * 0.85
      ) {
        return { pass: false, detail: `Full-width vertical advance mismatch (${JSON.stringify(res)})` };
      }
      return {
        pass: true,
        detail: `Verified full-width vertical advance (${res.latinPerChar.toFixed(1)}px vs ${res.cjkPerChar.toFixed(1)}px CJK)`,
      };
    },
  },
  {
    id: 'css-epub-word-break',
    group: 'css',
    description:
      'Verifies `-epub-word-break` (`normal`, `keep-all`, `break-all`) via rendered line-wrap counts and mid-word break positions.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const res = await settled.frame.evaluate(() => {
        const paragraphs = [...document.querySelectorAll('p')];
        const measureBreaks = (needle) => {
          const p = paragraphs.find((el) => (el.textContent ?? '').includes(needle));
          if (!p) return null;
          let lineCount = 0;
          let midWordBreaks = 0;
          let prevTop = null;
          let prevChar = '';
          const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
          let node;
          while ((node = walker.nextNode())) {
            const text = node.textContent ?? '';
            for (let i = 0; i < text.length; i += 1) {
              const range = document.createRange();
              range.setStart(node, i);
              range.setEnd(node, i + 1);
              const rect = range.getBoundingClientRect();
              if (rect.width === 0 && rect.height === 0) continue;
              if (prevTop === null) {
                lineCount = 1;
              } else if (Math.abs(rect.top - prevTop) > 4) {
                lineCount += 1;
                if (/[A-Za-z]/.test(prevChar) && /[A-Za-z]/.test(text[i])) {
                  midWordBreaks += 1;
                }
              }
              prevTop = rect.top;
              prevChar = text[i];
            }
          }
          return { lineCount, midWordBreaks };
        };
        return {
          normal: measureBreaks('The family of Dashwood'),
          keepAll: measureBreaks('The late owner of this estate'),
          breakAll: measureBreaks('In the society of his nephew'),
        };
      });

      if (
        !res.normal ||
        !res.keepAll ||
        !res.breakAll ||
        res.normal.lineCount < 2 ||
        res.normal.midWordBreaks !== 0 ||
        res.keepAll.lineCount < 2 ||
        res.keepAll.midWordBreaks !== 0 ||
        res.breakAll.lineCount < 2 ||
        res.breakAll.midWordBreaks < 1
      ) {
        return { pass: false, detail: `Word-break layout geometry mismatch (${JSON.stringify(res)})` };
      }
      return {
        pass: true,
        detail: `Verified -epub-word-break geometry (normal=${res.normal.midWordBreaks}, keep-all=${res.keepAll.midWordBreaks}, break-all=${res.breakAll.midWordBreaks} mid-word breaks)`,
      };
    },
  },
  {
    id: 'css-epub-writing-mode',
    group: 'css',
    description:
      'Verifies `-epub-writing-mode` (`horizontal-tb`, `vertical-rl`, `vertical-lr`) via inline character progression and column/block progression across all 3 sections.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }

      const measureSection = async (frame, needle) =>
        frame.evaluate((n) => {
          const p = [...document.querySelectorAll('p')].find((el) => (el.textContent ?? '').includes(n));
          const h1 = document.querySelector('h1');
          if (!p || !h1) return null;
          const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
          const node = walker.nextNode();
          if (!node || (node.textContent?.length ?? 0) < 6) return null;

          const charRect = (idx) => {
            const r = document.createRange();
            r.setStart(node, idx);
            r.setEnd(node, idx + 1);
            const rc = r.getBoundingClientRect();
            return { x: rc.x, y: rc.y, width: rc.width, height: rc.height };
          };

          const fullRange = document.createRange();
          fullRange.selectNodeContents(p);
          const lineRects = [...fullRange.getClientRects()]
            .filter((rc) => rc.width > 0 && rc.height > 0)
            .map((rc) => ({ x: rc.x, y: rc.y, width: rc.width, height: rc.height }));

          const pb = p.getBoundingClientRect();
          const hb = h1.getBoundingClientRect();
          return {
            c0: charRect(0),
            c5: charRect(5),
            pRect: { left: pb.left, top: pb.top, right: pb.right, bottom: pb.bottom, width: pb.width, height: pb.height },
            h1Rect: { left: hb.left, top: hb.top, right: hb.right, bottom: hb.bottom, width: hb.width, height: hb.height },
            lineRects,
          };
        }, needle);

      const sec1 = await measureSection(settled.frame, 'renders horizontally');
      if (
        !sec1 ||
        sec1.c5.x <= sec1.c0.x + 4 ||
        Math.abs(sec1.c5.y - sec1.c0.y) > 4 ||
        sec1.pRect.width <= sec1.pRect.height ||
        sec1.pRect.top < sec1.h1Rect.bottom - 1
      ) {
        return { pass: false, detail: `Section 1 horizontal-tb geometry mismatch (${JSON.stringify(sec1)})` };
      }

      await ctx.page.locator('#next-section').click({ timeout: 4000 });
      const frame2 = await waitForChapterFrameWithText(ctx.page, 'starting from the right-hand side', 5000);
      if (!frame2) {
        return { pass: false, detail: 'Section 2 of css-epub-writing-mode did not render' };
      }
      const sec2 = await measureSection(frame2, 'starting from the right-hand side');
      const sec2ColumnRl =
        !sec2 || sec2.lineRects.length < 2 ? true : sec2.lineRects[1].x < sec2.lineRects[0].x - 4;
      if (
        !sec2 ||
        sec2.c5.y <= sec2.c0.y + 4 ||
        Math.abs(sec2.c5.x - sec2.c0.x) > 4 ||
        sec2.pRect.height <= sec2.pRect.width ||
        sec2.pRect.left >= sec2.h1Rect.left - 4 ||
        !sec2ColumnRl
      ) {
        return { pass: false, detail: `Section 2 vertical-rl geometry mismatch (${JSON.stringify(sec2)})` };
      }

      await ctx.page.locator('#next-section').click({ timeout: 4000 });
      const frame3 = await waitForChapterFrameWithText(ctx.page, 'starting from the left-hand side', 5000);
      if (!frame3) {
        return { pass: false, detail: 'Section 3 of css-epub-writing-mode did not render' };
      }
      const sec3 = await measureSection(frame3, 'starting from the left-hand side');
      const sec3ColumnLr =
        !sec3 || sec3.lineRects.length < 2 ? true : sec3.lineRects[1].x > sec3.lineRects[0].x + 4;
      if (
        !sec3 ||
        sec3.c5.y <= sec3.c0.y + 4 ||
        Math.abs(sec3.c5.x - sec3.c0.x) > 4 ||
        sec3.pRect.height <= sec3.pRect.width ||
        sec3.pRect.left <= sec3.h1Rect.left + 4 ||
        !sec3ColumnLr
      ) {
        return { pass: false, detail: `Section 3 vertical-lr geometry mismatch (${JSON.stringify(sec3)})` };
      }

      return {
        pass: true,
        detail: 'Verified -epub-writing-mode layout geometry (horizontal-tb, vertical-rl, vertical-lr)',
      };
    },
  },

  // --- Navigation Documents (nav) ---
  {
    id: 'nav-access',
    group: 'nav',
    description: 'Verifies opening `#toc-panel` exposes the single TOC link (`Test passes if you can see this link`).',
    run: (ctx) => checkTocLabels(ctx, ['Test passes if you can see this link']),
  },
  {
    id: 'nav-activation',
    group: 'nav',
    description: 'Verifies clicking `Click to access 2nd content document` in `#toc-list` navigates to `content_002.xhtml`.',
    run: async (ctx) => {
      const tocRes = await checkTocLabels(ctx, [
        '1st content document',
        'Click to access 2nd content document',
      ]);
      if (!tocRes.pass) return tocRes;
      await ctx.page
        .getByRole('button', { name: 'Click to access 2nd content document', exact: true })
        .click({ timeout: 4000 });
      const frame = await waitForChapterFrameWithText(
        ctx.page,
        'Test passes if the navigation link leads here.',
        5000,
      );
      if (!frame) {
        return { pass: false, detail: 'Clicking TOC link did not navigate to content_002.xhtml' };
      }
      return { pass: true, detail: 'Activated TOC link and navigated to content_002.xhtml' };
    },
  },
  {
    id: 'nav-non-text_img',
    group: 'nav',
    description: 'Verifies an image-only TOC link uses its `<img>` `alt` text (`Description of the Abbey of Sénanque`) instead of raw `href` and navigates to `senanque.xhtml`.',
    run: (ctx) => checkNavImageLabelAndNavigate(ctx),
  },
  {
    id: 'nav-non-text_img_title',
    group: 'nav',
    description: 'Verifies an image-only TOC link prefers `<img>` `alt` (`Description of the Abbey of Sénanque`) over `title` (`Image of the Abbey`) and navigates to `senanque.xhtml`.',
    run: (ctx) => checkNavImageLabelAndNavigate(ctx),
  },
  {
    id: 'nav-spine_in-spine',
    group: 'nav',
    description: 'Verifies both TOC links are accessible in `#toc-list` when the navigation document is included in the spine.',
    run: (ctx) =>
      checkTocLabels(ctx, [
        'Test passes if you can see two links (first link)',
        'Test passes if you can see two links (second link)',
      ]),
  },
  {
    id: 'nav-spine_in-spine-hidden-toc-css',
    group: 'nav',
    description: 'Verifies a `display: none` TOC item is hidden in the spine nav document while both links remain visible in `#toc-list`.',
    run: (ctx) => checkNavHiddenInSpine(ctx, false),
  },
  {
    id: 'nav-spine_in-spine-hidden-toc-html',
    group: 'nav',
    description: 'Verifies a `hidden` TOC item is hidden in the spine nav document while both links remain visible in `#toc-list`.',
    run: (ctx) => checkNavHiddenInSpine(ctx, true),
  },
  {
    id: 'nav-spine_in-spine-no-list-style',
    group: 'nav',
    description: 'Verifies spine nav `<ol>` renders `list-style-type: lower-greek` while `#toc-list` disregards it (`list-style-type: none`).',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const spineListStyle = await settled.frame.evaluate(() => {
        const ol = document.querySelector('nav ol');
        return ol ? getComputedStyle(ol).listStyleType : null;
      });
      if (spineListStyle !== 'lower-greek') {
        return {
          pass: false,
          detail: `Expected spine nav <ol> list-style-type "lower-greek", got "${spineListStyle}"`,
        };
      }
      const tocRes = await checkTocLabels(ctx, [
        'Test passes if you can see two links: the first link',
        'the second link',
      ]);
      if (!tocRes.pass) return tocRes;
      const styles = tocRes.toc?.listStyleTypes ?? [];
      if (styles.length === 0 || styles.some((val) => val !== 'none')) {
        return {
          pass: false,
          detail: `Expected #toc-list list-style-type "none", got ${JSON.stringify(styles)}`,
        };
      }
      return {
        pass: true,
        detail: 'Spine nav used lower-greek while #toc-list rendered with list-style-type: none',
      };
    },
  },
  {
    id: 'nav-spine_not-in-spine',
    group: 'nav',
    description: 'Verifies `content_001.xhtml` opens and both TOC links remain accessible in `#toc-list` when the navigation document is omitted from the spine.',
    run: async (ctx) => {
      const openRes = await checkOpensWithExpectedText(
        ctx,
        'Test passes if you can access the two links in the navigation document, which is not in the spine.',
      );
      if (!openRes.pass) return openRes;
      return checkTocLabels(ctx, [
        'Test passes if you can see two links (first link)',
        'Test passes if you can see two links (second link)',
      ]);
    },
  },

  // --- OCF (ocf) ---
  {
    id: 'ocf-package_arbitrary',
    group: 'ocf',
    description: 'Verifies `META-INF/container.xml` selects the package in `FOO/BAR/package.opf` rather than `EPUB/` or `OEBPS/`.',
    run: (ctx) => checkOpensWithExpectedText(ctx, 'Test passes if you see this.', 'Test fails'),
  },
  {
    id: 'ocf-package_multiple',
    group: 'ocf',
    description: 'Verifies the reading system uses the first `<rootfile>` entry in `META-INF/container.xml`.',
    run: (ctx) => checkOpensWithExpectedText(ctx, 'Test passes if you see this.', 'Test fails'),
  },
  {
    id: 'ocf-metainf-inc',
    group: 'ocf',
    description: 'Verifies an extra non-reserved file in `META-INF/` is ignored without error.',
    run: (ctx) => checkOpensWithExpectedText(ctx, 'Test passes if this page of the book can be accessed without any error.'),
  },
  {
    id: 'ocf-metainf-manifest',
    group: 'ocf',
    description: 'Verifies `META-INF/manifest.xml` is ignored so only the single package spine item (`Section 1 of 1`) is accessible.',
    run: async (ctx) => {
      const openRes = await checkOpensWithExpectedText(
        ctx,
        'Test passes if only this page of the book is accessible by the reader.',
      );
      if (!openRes.pass) return openRes;
      const indicator = (await ctx.page.locator('#section-indicator').textContent())?.trim() ?? '';
      if (indicator !== 'Section 1 of 1') {
        return { pass: false, detail: `Expected "Section 1 of 1", got "${indicator}"` };
      }
      return { pass: true, detail: 'META-INF/manifest.xml ignored (Section 1 of 1)' };
    },
  },
  {
    id: 'ocf-url_manifest',
    group: 'ocf',
    description: 'Verifies a manifest item located in an arbitrary subfolder (`EPUB/foo/content_001.xhtml`) opens.',
    run: (ctx) => checkOpensWithExpectedText(ctx, 'Test passes if this page opens.'),
  },
  {
    id: 'ocf-url_relative',
    group: 'ocf',
    description: 'Verifies a manifest item resolved relative to a package in `foo/BAR/baz.opf` opens.',
    run: (ctx) => checkOpensWithExpectedText(ctx, 'Test passes if this page opens.'),
  },
  {
    id: 'ocf-url_link-relative',
    group: 'ocf',
    description: 'Verifies a relative `../media/imgs/monastery.jpg` image link resolves and loads.',
    run: (ctx) => checkImageLoads(ctx, 'img'),
  },
  {
    id: 'ocf-url_link-path-absolute',
    group: 'ocf',
    description: 'Verifies a container-root path-absolute `/media/imgs/monastery.jpg` image link resolves and loads.',
    run: (ctx) => checkImageLoads(ctx, 'img'),
  },
  {
    id: 'ocf-url_link-leaking-relative',
    group: 'ocf',
    description: 'Verifies a relative link with excess `../` segments (`../../../../media/imgs/monastery.jpg`) resolves to the container root and loads.',
    run: (ctx) => checkImageLoads(ctx, 'img'),
  },
  {
    id: 'ocf-font_obfuscation',
    group: 'ocf',
    description: 'Verifies an obfuscated TrueType font (`Lobster.ttf`) de-obfuscates, loads via `document.fonts`, and applies to `.font-truetype`.',
    run: (ctx) => checkFontFaceLoads(ctx, 'Lobster', '.font-truetype'),
  },
  {
    id: 'ocf-font_obfuscation_bis',
    group: 'ocf',
    description: 'Verifies an obfuscated TrueType font using a mismatched publication identifier does not load via `document.fonts` on `.font-truetype`.',
    run: (ctx) => checkFontFaceDoesNotLoad(ctx, 'Lobster', '.font-truetype'),
  },
  {
    id: 'ocf-zip-comp',
    group: 'ocf',
    description: 'Verifies an OCF ZIP container using non-Deflate compression (BZIP2) is rejected with an explicit unsupported compression error alert.',
    packageOptions: { compressionMethod: ZIP_METHOD_BZIP2 },
    run: (ctx) => checkArchiveRejected(ctx, UNSUPPORTED_COMPRESSION_ERROR_MESSAGE),
  },
  {
    id: 'ocf-zip-mult',
    group: 'ocf',
    description: 'Verifies a multi-disk OCF ZIP container (non-zero EOCD disk number) is rejected with an explicit malformed archive error alert.',
    packageOptions: { multiDisk: true },
    run: (ctx) => checkArchiveRejected(ctx, MALFORMED_ARCHIVE_ERROR_MESSAGE),
  },

  // --- Package Documents (pkg) ---
  {
    id: 'pkg-spine-order',
    group: 'pkg',
    description: 'Steps through all 4 spine items and verifies exact spine order (`first`, `second`, `third`, `last`) rather than filename or manifest order.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const expectedPages = [
        'This page must appear first.',
        'This page must appear second.',
        'This page must appear third.',
        'This page must appear last.',
      ];
      for (let i = 0; i < expectedPages.length; i += 1) {
        const frame = await waitForChapterFrameWithText(ctx.page, expectedPages[i], 5000);
        if (!frame) {
          return { pass: false, detail: `Section ${i + 1} did not display "${expectedPages[i]}"` };
        }
        if (i < expectedPages.length - 1) {
          await ctx.page.locator('#next-section').click({ timeout: 4000 });
        }
      }
      return { pass: true, detail: 'All 4 spine items rendered in exact spine order' };
    },
  },
  {
    id: 'pkg-spine-order-svg',
    group: 'pkg',
    description: 'Steps through all 4 SVG spine items and verifies exact order (`Page 1` through `Page 4`).',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const expectedPages = ['Page 1', 'Page 2', 'Page 3', 'Page 4'];
      for (let i = 0; i < expectedPages.length; i += 1) {
        const frame = await waitForChapterFrameWithText(ctx.page, expectedPages[i], 5000);
        if (!frame) {
          return { pass: false, detail: `SVG section ${i + 1} did not display "${expectedPages[i]}"` };
        }
        if (i < expectedPages.length - 1) {
          await ctx.page.locator('#next-section').click({ timeout: 4000 });
        }
      }
      return { pass: true, detail: 'All 4 SVG spine items rendered in exact spine order' };
    },
  },
  {
    id: 'pkg-spine-duplicate-item-rendering',
    group: 'pkg',
    description:
      'Verifies duplicate `<itemref>` entries in the spine each mount a fresh chapter frame (`Section 1 of 4` through `Section 4 of 4`) and disable `#next-section` only at the final duplicate.',
    run: async (ctx) => {
      const first = await checkOpensWithExpectedText(ctx, 'displays three identical pages after this one.');
      if (!first.pass) return first;
      const indicator1 = (await ctx.page.locator('#section-indicator').textContent())?.trim() ?? '';
      if (indicator1 !== 'Section 1 of 4') {
        return { pass: false, detail: `Expected "Section 1 of 4", got "${indicator1}"` };
      }
      if (await ctx.page.locator('#next-section').isDisabled()) {
        return { pass: false, detail: '#next-section was unexpectedly disabled on Section 1 of 4' };
      }
      const frame1 = await waitForChapterFrameWithText(ctx.page, 'displays three identical pages after this one.', 4000);
      if (!frame1) {
        return { pass: false, detail: 'Could not locate initial frame for Section 1 of 4' };
      }
      await frame1.evaluate(() => {
        window.__kathaDupStep = 1;
      });

      for (let sec = 2; sec <= 4; sec += 1) {
        await ctx.page.locator('#next-section').click();
        const freshFrame = await pollUntil(async () => {
          const text = (await ctx.page.locator('#section-indicator').textContent())?.trim();
          if (text !== `Section ${sec} of 4`) return null;
          for (const frame of ctx.page.frames()) {
            if (!frame.url().startsWith('blob:')) continue;
            try {
              const state = await frame.evaluate(() => ({
                text: document.documentElement?.textContent ?? '',
                prevMarker: window.__kathaDupStep ?? null,
              }));
              if (state.text.includes('This document occurs three times in the spine.') && state.prevMarker === null) {
                return frame;
              }
            } catch {
              // Frame may still be navigating.
            }
          }
          return null;
        }, 4000);
        if (!freshFrame) {
          const actual = (await ctx.page.locator('#section-indicator').textContent())?.trim() ?? '';
          return {
            pass: false,
            detail: `Duplicate spine section ${sec} did not mount a fresh frame (indicator="${actual}")`,
          };
        }
        await freshFrame.evaluate((step) => {
          window.__kathaDupStep = step;
        }, sec);
        const nextDisabled = await ctx.page.locator('#next-section').isDisabled();
        if (sec < 4 && nextDisabled) {
          return { pass: false, detail: `#next-section was disabled early at Section ${sec} of 4` };
        }
        if (sec === 4 && !nextDisabled) {
          return { pass: false, detail: '#next-section remained enabled at final Section 4 of 4' };
        }
      }
      return { pass: true, detail: 'All 3 duplicate spine references mounted fresh frames sequentially (Section 1–4 of 4)' };
    },
  },
  {
    id: 'pkg-spine-duplicate-item-ui',
    group: 'pkg',
    description:
      'Verifies duplicate `<itemref>` entries in the spine can each be independently bookmarked (`Section 2 of 4`, `Section 3 of 4`, `Section 4 of 4`) and clicking each bookmark jumps to its exact duplicate section.',
    run: async (ctx) => {
      const first = await checkOpensWithExpectedText(
        ctx,
        'recognizes the following three identical documents independently in the UI',
      );
      if (!first.pass) return first;
      const indicator1 = (await ctx.page.locator('#section-indicator').textContent())?.trim() ?? '';
      if (indicator1 !== 'Section 1 of 4') {
        return { pass: false, detail: `Expected "Section 1 of 4", got "${indicator1}"` };
      }

      const frame1 = await waitForChapterFrameWithText(
        ctx.page,
        'recognizes the following three identical documents independently in the UI',
        4000,
      );
      if (!frame1) {
        return { pass: false, detail: 'Could not locate initial frame for Section 1 of 4' };
      }
      await frame1.evaluate(() => {
        window.__kathaDupStep = 1;
      });

      for (let sec = 2; sec <= 4; sec += 1) {
        await ctx.page.locator('#next-section').click();
        const freshFrame = await pollUntil(async () => {
          const text = (await ctx.page.locator('#section-indicator').textContent())?.trim();
          if (text !== `Section ${sec} of 4`) return null;
          for (const frame of ctx.page.frames()) {
            if (!frame.url().startsWith('blob:')) continue;
            try {
              const state = await frame.evaluate(() => ({
                text: document.documentElement?.textContent ?? '',
                prevMarker: window.__kathaDupStep ?? null,
              }));
              if (state.text.includes('This document occurs three times in the spine.') && state.prevMarker === null) {
                return frame;
              }
            } catch {
              // Frame may still be navigating.
            }
          }
          return null;
        }, 4000);
        if (!freshFrame) {
          const actual = (await ctx.page.locator('#section-indicator').textContent())?.trim() ?? '';
          return {
            pass: false,
            detail: `Duplicate spine section ${sec} did not mount a fresh frame (indicator="${actual}")`,
          };
        }
        await freshFrame.evaluate((step) => {
          window.__kathaDupStep = step;
        }, sec);

        const pressedBefore = await ctx.page.locator('#bookmark-toggle').getAttribute('aria-pressed');
        if (pressedBefore !== 'false') {
          return {
            pass: false,
            detail: `Expected #bookmark-toggle aria-pressed="false" on Section ${sec} of 4 before bookmarking, got "${pressedBefore}"`,
          };
        }
        await ctx.page.locator('#bookmark-toggle').click();
        const bookmarked = await pollUntil(async () => {
          const pressed = await ctx.page.locator('#bookmark-toggle').getAttribute('aria-pressed');
          return pressed === 'true' ? true : null;
        }, 4000);
        if (!bookmarked) {
          return {
            pass: false,
            detail: `Bookmarking duplicate Section ${sec} of 4 did not set #bookmark-toggle aria-pressed="true"`,
          };
        }
      }

      await openNotesBookmarks(ctx.page);
      const panelReady = await pollUntil(async () => {
        if (!(await ctx.page.locator('#notes-panel').isVisible())) return null;
        const countText = (await ctx.page.locator('#bookmarks-count').textContent())?.trim() ?? '';
        return countText === '3 bookmarks' ? countText : null;
      }, 4000);
      if (!panelReady) {
        const countText = (await ctx.page.locator('#bookmarks-count').textContent())?.trim() ?? '';
        return {
          pass: false,
          detail: `Expected 3 independent bookmarks in #notes-panel, got "${countText}"`,
        };
      }

      const jumpButtons = ctx.page.locator('#bookmarks-list .bookmark-jump-button');
      const buttonCount = await jumpButtons.count();
      if (buttonCount !== 3) {
        return {
          pass: false,
          detail: `Expected 3 bookmark jump buttons, got ${buttonCount}`,
        };
      }

      for (let i = 0; i < 3; i += 1) {
        const expectedSection = i + 2;
        await openNotesBookmarks(ctx.page);
        await jumpButtons.nth(i).click();
        const landed = await pollUntil(async () => {
          const indicator = (await ctx.page.locator('#section-indicator').textContent())?.trim() ?? '';
          return indicator === `Section ${expectedSection} of 4` ? indicator : null;
        }, 4000);
        if (!landed) {
          const actual = (await ctx.page.locator('#section-indicator').textContent())?.trim() ?? '';
          return {
            pass: false,
            detail: `Clicking bookmark ${i + 1} expected "Section ${expectedSection} of 4", got "${actual}"`,
          };
        }
      }

      return {
        pass: true,
        detail: 'All 3 duplicate spine items bookmarked independently and jumped to Sections 2, 3, and 4 of 4',
      };
    },
  },
  {
    id: 'pkg-spine-unknown',
    group: 'pkg',
    description: 'Verifies an unknown property on a spine `<itemref>` is ignored and the EPUB opens cleanly.',
    run: (ctx) => checkOpensWithExpectedText(ctx, 'Test passes if the EPUB opens.'),
  },
  {
    id: 'pkg-manifest-unknown',
    group: 'pkg',
    description: 'Verifies an unknown property on a manifest `<item>` is ignored and the EPUB opens cleanly.',
    run: (ctx) => checkOpensWithExpectedText(ctx, 'Test passes if the EPUB opens.'),
  },
  {
    id: 'pkg-meta-unknown',
    group: 'pkg',
    description: 'Verifies an unknown property on a package `<meta>` element is ignored and the EPUB opens cleanly.',
    run: (ctx) => checkOpensWithExpectedText(ctx, 'Test passes if the EPUB opens.'),
  },
  {
    id: 'pkg-collections-unknown',
    group: 'pkg',
    description: 'Verifies a `<collection>` with an unknown role is ignored and the EPUB opens cleanly.',
    run: (ctx) => checkOpensWithExpectedText(ctx, 'Test passes if the EPUB opens.'),
  },
  {
    id: 'pkg-version-backward',
    group: 'pkg',
    description: 'Verifies an EPUB whose package `version` attribute is less than `3.0` (`version="0"`) still opens.',
    run: (ctx) => checkOpensWithExpectedText(ctx, 'Test passes if the EPUB opens.'),
  },
  {
    id: 'pkg-title-order',
    group: 'pkg',
    description: 'Verifies the reader UI heading uses the first `<dc:title>` (`pkg-title-order`) rather than later titles.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const heading = (await ctx.page.locator('#page-heading').textContent())?.trim() ?? '';
      if (heading !== 'pkg-title-order') {
        return { pass: false, detail: `Expected heading "pkg-title-order", got "${heading}"` };
      }
      return { pass: true, detail: `Heading displayed first <dc:title> ("${heading}")` };
    },
  },
  {
    id: 'pkg-creator-order',
    group: 'pkg',
    description: 'Verifies the library UI displays all five creators (`Dave Cramer`, `Wendy Reid`, `Dan Lazin`, `Ivan Herman`, `Brady Duga`) in strict order.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const meta = await readLibraryCardMetadata(ctx.page);
      if (!meta) return { pass: false, detail: 'No book entry found in library list' };
      const text = meta.fullText;
      const expectedCreators = ['Dave Cramer', 'Wendy Reid', 'Dan Lazin', 'Ivan Herman', 'Brady Duga'];
      const indices = [];
      for (const creator of expectedCreators) {
        const idx = text.indexOf(creator);
        if (idx < 0) {
          return { pass: false, detail: `Creator "${creator}" not found in library entry ("${text.trim()}")` };
        }
        indices.push(idx);
      }
      for (let i = 1; i < expectedCreators.length; i += 1) {
        if (indices[i] <= indices[i - 1]) {
          return {
            pass: false,
            detail: `Creator "${expectedCreators[i]}" appeared before "${expectedCreators[i - 1]}"`,
          };
        }
      }
      return { pass: true, detail: 'All 5 creators displayed in exact package order' };
    },
  },
  {
    id: 'pkg-meta-whitespace',
    group: 'pkg',
    description: 'Verifies leading, trailing, and excess internal whitespace (including tabs and newlines) in package metadata is collapsed to single spaces and the expected title renders.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const headingRaw = (await ctx.page.locator('#page-heading').textContent()) ?? '';
      const meta = await readLibraryCardMetadata(ctx.page);
      if (!meta) return { pass: false, detail: 'No book entry found in library list' };
      const leafMatches = meta.spans.filter(
        (s) => s.text.includes('Dave') && s.text.includes('Cramer'),
      );
      const rawAuthor = leafMatches.length > 0 ? leafMatches[leafMatches.length - 1].text : meta.fullText;
      const excessWhitespaceRe = /^\s|\s$|[\t\r\n]| {2,}/;
      const hasExcessWhitespace =
        excessWhitespaceRe.test(headingRaw) || excessWhitespaceRe.test(rawAuthor);
      if (hasExcessWhitespace || headingRaw !== 'pkg-meta-whitespace' || !rawAuthor.includes('Dave Cramer')) {
        return {
          pass: false,
          detail: `Unnormalized or unexpected metadata (title=${JSON.stringify(headingRaw)}, author=${JSON.stringify(rawAuthor)})`,
        };
      }
      return { pass: true, detail: `Metadata whitespace normalized (title="${headingRaw}", author="${rawAuthor}")` };
    },
  },
  {
    id: 'pkg-lang_but_not_content',
    group: 'pkg',
    description: 'Verifies `<q>` and chapter text render and content document does not inherit `xml:lang="fr"` or French `«`/`»` quotes from the package document.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const info = await settled.frame.evaluate(() => {
        const root = document.documentElement;
        const lang = (root.getAttribute('lang') || root.getAttribute('xml:lang') || '').toLowerCase();
        const bodyText = document.body?.textContent ?? '';
        const hasExpectedText = bodyText.includes("Le mieux est l'ennemi du bien");
        const q = document.querySelector('q');
        if (!q) {
          return { lang, hasExpectedText, hasQ: false, matchesLangFr: false, quotes: '' };
        }
        const quotes = getComputedStyle(q).quotes ?? '';
        const matchesLangFr = typeof q.matches === 'function' ? q.matches(':lang(fr)') : false;
        return { lang, hasExpectedText, hasQ: true, matchesLangFr, quotes };
      });
      if (!info.hasExpectedText || !info.hasQ) {
        return {
          pass: false,
          detail: `Expected chapter text or <q> element missing (${JSON.stringify(info)})`,
        };
      }
      if (info.lang.startsWith('fr') || info.matchesLangFr || info.quotes.includes('«') || info.quotes.includes('»')) {
        return { pass: false, detail: `Content inherited French language or quotes (${JSON.stringify(info)})` };
      }
      return {
        pass: true,
        detail: `Content did not inherit package lang="fr" (lang="${info.lang}", quotes=${info.quotes})`,
      };
    },
  },
  {
    id: 'pkg-dir_but_not_content',
    group: 'pkg',
    description: 'Verifies content document does not inherit `dir="rtl"` from the package document (`direction` remains `ltr`).',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const info = await settled.frame.evaluate(() => {
        const bodyDir = getComputedStyle(document.body).direction;
        const ul = document.querySelector('ul');
        const ulDir = ul ? getComputedStyle(ul).direction : '';
        return { bodyDir, ulDir };
      });
      if (info.bodyDir !== 'ltr' || info.ulDir !== 'ltr') {
        return { pass: false, detail: `Content inherited RTL direction (${JSON.stringify(info)})` };
      }
      return { pass: true, detail: 'Content kept LTR direction (did not inherit package dir="rtl")' };
    },
  },
  {
    id: 'pkg-dir-auto_root-rtl',
    group: 'pkg',
    description: 'Verifies explicit `dir="auto"` on `<dc:title>` overrides `<package dir="rtl">` in `#page-heading` and the library card.',
    run: (ctx) =>
      checkTitleDirection(ctx, {
        expectedTitle: 'CSS: مغامرة جديدة!',
        expectedDirAttr: 'auto',
        expectedComputedDir: 'ltr',
      }),
  },
  {
    id: 'pkg-dir-auto_root-unset',
    group: 'pkg',
    description: 'Verifies explicit `dir="auto"` on `<dc:title>` applies `dir="auto"` to `#page-heading` and the library card.',
    run: (ctx) =>
      checkTitleDirection(ctx, {
        expectedTitle: 'CSS: הרפתקה חדשה!',
        expectedDirAttr: 'auto',
        expectedComputedDir: 'ltr',
      }),
  },
  {
    id: 'pkg-dir_creator-rtl',
    group: 'pkg',
    description: 'Verifies `<dc:creator dir="rtl">` renders the creator span with `dir="rtl"` and computed `rtl` direction in the library card.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      await ctx.page.getByRole('button', { name: 'Back to library' }).click();
      await ctx.page.locator('#book-list').waitFor({ state: 'visible', timeout: 5000 });
      const creator = await ctx.page.evaluate(() => {
        const authors = [...document.querySelectorAll('#book-list li .book-author')];
        const match = authors.find((el) => (el.textContent ?? '').trim() === 'Dave Cramer');
        if (!match) return null;
        return {
          text: (match.textContent ?? '').trim(),
          dirAttr: match.getAttribute('dir'),
          computedDir: getComputedStyle(match).direction,
        };
      });
      if (!creator) {
        return { pass: false, detail: 'Creator "Dave Cramer" .book-author span not found in library card' };
      }
      if (creator.dirAttr !== 'rtl' || creator.computedDir !== 'rtl') {
        return { pass: false, detail: `Expected creator dir="rtl" (computed rtl), got ${JSON.stringify(creator)}` };
      }
      return { pass: true, detail: 'Library card creator "Dave Cramer" rendered with dir="rtl" (computed rtl)' };
    },
  },
  {
    id: 'pkg-dir_rtl-root-ltr',
    group: 'pkg',
    description: 'Verifies `<dc:title dir="rtl">` overrides `<package dir="ltr">` with `dir="rtl"` and computed `rtl` direction.',
    run: (ctx) =>
      checkTitleDirection(ctx, {
        expectedTitle: 'CSS: הרפתקה חדשה!',
        expectedDirAttr: 'rtl',
        expectedComputedDir: 'rtl',
      }),
  },
  {
    id: 'pkg-dir_rtl-root-unset',
    group: 'pkg',
    description: 'Verifies `<dc:title dir="rtl">` with unset root `dir` applies `dir="rtl"` and computed `rtl` direction.',
    run: (ctx) =>
      checkTitleDirection(ctx, {
        expectedTitle: 'CSS: הרפתקה חדשה!',
        expectedDirAttr: 'rtl',
        expectedComputedDir: 'rtl',
      }),
  },
  {
    id: 'pkg-dir_unset-root-rtl',
    group: 'pkg',
    description: 'Verifies `<dc:title>` without `dir` inherits `dir="rtl"` from `<package dir="rtl">`.',
    run: (ctx) =>
      checkTitleDirection(ctx, {
        expectedTitle: 'CSS: مغامرة جديدة!',
        expectedDirAttr: 'rtl',
        expectedComputedDir: 'rtl',
      }),
  },
  {
    id: 'pkg-dir_unset-root-unset',
    group: 'pkg',
    description: 'Verifies `<dc:title>` without `dir` or ancestor `dir` omits the `dir` attribute and keeps default `ltr` direction.',
    run: (ctx) =>
      checkTitleDirection(ctx, {
        expectedTitle: 'CSS: مغامرة جديدة!',
        expectedDirAttr: null,
        expectedComputedDir: 'ltr',
      }),
  },
  {
    id: 'pkg-spine-progression-default',
    group: 'pkg',
    description: 'Verifies omitted `page-progression-direction` with `dc:language="ar"` infers RTL reflowable pagination and `ArrowLeft`/`ArrowRight` navigation.',
    run: (ctx) => checkReflowableSpineProgression(ctx, 'rtl'),
  },
  {
    id: 'pkg-spine-progression-pre-paginated',
    group: 'pkg',
    description:
      'Verifies a pre-paginated publication with `page-progression-direction="ltr"` and RTL chapter content holds at page 1 on `ArrowLeft`, steps strictly forward through pages 1–4 via `ArrowRight`, and reverses through exact prior spreads via `ArrowLeft`.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const hasFxl = await ctx.page.evaluate(() => Boolean(document.querySelector('foliate-fxl')));
      if (!hasFxl) {
        return { pass: false, detail: 'Expected fixed-layout <foliate-fxl> element for pre-paginated book' };
      }

      const readVisiblePages = async () => {
        const nums = new Set();
        for (const frame of ctx.page.frames()) {
          if (!frame.url().startsWith('blob:')) continue;
          const text = await frame.evaluate(() => document.documentElement?.textContent ?? '').catch(() => '');
          for (const match of text.matchAll(/\(page ([1-4])\)/g)) {
            nums.add(Number(match[1]));
          }
        }
        return [...nums].sort((a, b) => a - b);
      };

      const initialPages = await pollUntil(async () => {
        const pages = await readVisiblePages();
        return pages.length === 1 && pages[0] === 1 ? pages : null;
      }, 4000);
      if (!initialPages) {
        const actual = await readVisiblePages();
        return { pass: false, detail: `Expected initial view to show only page 1, got ${JSON.stringify(actual)}` };
      }

      await ctx.page.locator('#reader-viewport').focus();
      await ctx.page.keyboard.press('ArrowLeft');
      await ctx.page.waitForTimeout(200);
      const afterBoundaryLeft = await readVisiblePages();
      if (afterBoundaryLeft.length !== 1 || afterBoundaryLeft[0] !== 1) {
        return {
          pass: false,
          detail: `Pressing ArrowLeft at page 1 unexpectedly navigated to ${JSON.stringify(afterBoundaryLeft)}`,
        };
      }

      const spreadHistory = [initialPages];
      const visited = new Set(initialPages);
      for (let step = 0; step < 3; step += 1) {
        const prev = spreadHistory[spreadHistory.length - 1];
        if (prev[prev.length - 1] === 4) break;
        await ctx.page.keyboard.press('ArrowRight');
        const nextPages = await pollUntil(async () => {
          const pages = await readVisiblePages();
          if (pages.length === 0) return null;
          return JSON.stringify(pages) !== JSON.stringify(prev) ? pages : null;
        }, 2500);
        if (!nextPages) {
          return {
            pass: false,
            detail: `Pressing ArrowRight from ${JSON.stringify(prev)} did not advance`,
          };
        }
        if (nextPages[0] !== prev[prev.length - 1] + 1) {
          return {
            pass: false,
            detail: `Expected next LTR spread after ${JSON.stringify(prev)} to start at page ${prev[prev.length - 1] + 1}, got ${JSON.stringify(nextPages)}`,
          };
        }
        spreadHistory.push(nextPages);
        for (const p of nextPages) visited.add(p);
      }

      if (
        visited.size !== 4 ||
        ![1, 2, 3, 4].every((p) => visited.has(p)) ||
        spreadHistory[spreadHistory.length - 1][spreadHistory[spreadHistory.length - 1].length - 1] !== 4
      ) {
        return {
          pass: false,
          detail: `ArrowRight did not traverse all 4 pages sequentially (${JSON.stringify(spreadHistory)})`,
        };
      }

      for (let i = spreadHistory.length - 2; i >= 0; i -= 1) {
        const expected = spreadHistory[i];
        await ctx.page.keyboard.press('ArrowLeft');
        const backPages = await pollUntil(async () => {
          const pages = await readVisiblePages();
          return JSON.stringify(pages) === JSON.stringify(expected) ? pages : null;
        }, 2500);
        if (!backPages) {
          const actual = await readVisiblePages();
          return {
            pass: false,
            detail: `Pressing ArrowLeft expected previous spread ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
          };
        }
      }

      return {
        pass: true,
        detail: `Pre-paginated book progressed strictly LTR (${spreadHistory.map((s) => `[${s.join(',')}]`).join(' -> ')}) and reversed cleanly via ArrowLeft`,
      };
    },
  },
  {
    id: 'pkg-spine-progression_ltr',
    group: 'pkg',
    description: 'Verifies explicit `page-progression-direction="ltr"` uses LTR reflowable pagination and `ArrowRight`/`ArrowLeft` navigation.',
    run: (ctx) => checkReflowableSpineProgression(ctx, 'ltr'),
  },
  {
    id: 'pkg-spine-progression_rtl',
    group: 'pkg',
    description: 'Verifies explicit `page-progression-direction="rtl"` uses RTL reflowable pagination and `ArrowLeft`/`ArrowRight` navigation.',
    run: (ctx) => checkReflowableSpineProgression(ctx, 'rtl'),
  },
  {
    id: 'pkg-spine-duplicate-item-hyperlink',
    group: 'pkg',
    description:
      'Verifies clicking a hyperlink to a duplicated spine item navigates to the first duplicate (`Section 2 of 4`) and steps forward through two more fresh duplicate frames (`Section 3` and `Section 4 of 4`).',
    run: async (ctx) => {
      const first = await checkOpensWithExpectedText(ctx, 'navigates to the first of three duplicate');
      if (!first.pass) return first;
      const frame = await waitForChapterFrameWithText(ctx.page, 'navigates to the first of three duplicate', 4000);
      if (!frame) return { pass: false, detail: 'Could not locate initial chapter frame' };
      await frame.locator('a[href="content_002.xhtml"]').click({ timeout: 4000 });
      const firstDupFrame = await pollUntil(async () => {
        const indicator = (await ctx.page.locator('#section-indicator').textContent())?.trim() ?? '';
        if (indicator !== 'Section 2 of 4') return null;
        return waitForChapterFrameWithText(ctx.page, 'This document occurs three times in the spine.', 500);
      }, 4000);
      if (!firstDupFrame) {
        const actual = (await ctx.page.locator('#section-indicator').textContent())?.trim() ?? '';
        return { pass: false, detail: `Expected "Section 2 of 4" after clicking link, got "${actual}"` };
      }
      await firstDupFrame.evaluate(() => {
        window.__kathaDupStep = 2;
      });
      for (let sec = 3; sec <= 4; sec += 1) {
        if (await ctx.page.locator('#next-section').isDisabled()) {
          return { pass: false, detail: `#next-section disabled before reaching duplicate Section ${sec} of 4` };
        }
        await ctx.page.locator('#next-section').click();
        const nextFrame = await pollUntil(async () => {
          const indicator = (await ctx.page.locator('#section-indicator').textContent())?.trim() ?? '';
          if (indicator !== `Section ${sec} of 4`) return null;
          for (const candidate of ctx.page.frames()) {
            if (!candidate.url().startsWith('blob:')) continue;
            try {
              const state = await candidate.evaluate(() => ({
                text: document.documentElement?.textContent ?? '',
                prevMarker: window.__kathaDupStep ?? null,
              }));
              if (state.text.includes('This document occurs three times in the spine.') && state.prevMarker === null) {
                return candidate;
              }
            } catch {
              // Frame may still be navigating.
            }
          }
          return null;
        }, 4000);
        if (!nextFrame) {
          const actual = (await ctx.page.locator('#section-indicator').textContent())?.trim() ?? '';
          return {
            pass: false,
            detail: `Stepping forward after hyperlink did not mount fresh Section ${sec} of 4 (indicator="${actual}")`,
          };
        }
        await nextFrame.evaluate((step) => {
          window.__kathaDupStep = step;
        }, sec);
      }
      if (!(await ctx.page.locator('#next-section').isDisabled())) {
        return { pass: false, detail: '#next-section remained enabled at final Section 4 of 4' };
      }
      return {
        pass: true,
        detail: 'Hyperlink navigated to first duplicate (Section 2 of 4) and stepped through Sections 3 and 4 of 4',
      };
    },
  },
  {
    id: 'pkg-spine-nonlinear-activation',
    group: 'pkg',
    description: 'Verifies clicking an XHTML link to a `linear="no"` spine item opens the non-linear document.',
    run: async (ctx) => {
      const first = await checkOpensWithExpectedText(ctx, 'leads you to the next document.');
      if (!first.pass) return first;
      const frame = await waitForChapterFrameWithText(ctx.page, 'leads you to the next document.', 4000);
      if (!frame) return { pass: false, detail: 'Could not locate initial chapter frame' };
      await frame.locator('a[href="content_002.xhtml"]').click({ timeout: 4000 });
      const targetFrame = await waitForChapterFrameWithText(
        ctx.page,
        'Test passes if following the link opens this page.',
        4000,
      );
      if (!targetFrame) {
        return { pass: false, detail: 'Clicking link did not navigate to non-linear spine document' };
      }
      return { pass: true, detail: 'Clicking link opened non-linear spine document' };
    },
  },
  {
    id: 'pkg-unique-id',
    group: 'pkg',
    description: 'Verifies two publications sharing the same `dc:identifier` (`pkg-unique-id` and `pkg-unique-id_duplicate`) are stored and displayed independently in the library.',
    run: async (ctx) => {
      const first = await checkOpensWithExpectedText(ctx, 'Unique identifier not unique');
      if (!first.pass) return first;
      if (typeof ctx.loadEpub !== 'function') {
        return { pass: false, detail: 'Runner context is missing loadEpub helper' };
      }
      await ctx.page.getByRole('button', { name: 'Back to library' }).click();
      await ctx.page.locator('#book-list').waitFor({ state: 'visible', timeout: 5000 });

      await ctx.loadEpub('pkg-unique-id_duplicate');
      const second = await checkOpensWithExpectedText(ctx, 'Unique identifier reused');
      if (!second.pass) return second;

      await ctx.page.getByRole('button', { name: 'Back to library' }).click();
      await ctx.page.locator('#book-list').waitFor({ state: 'visible', timeout: 5000 });
      const titles = await pollUntil(async () => {
        const list = await ctx.page.evaluate(() =>
          [...document.querySelectorAll('#book-list li .book-title')].map((el) => (el.textContent ?? '').trim()),
        );
        return list.length === 2 && list.includes('pkg-unique-id') && list.includes('pkg-unique-id_duplicate')
          ? list
          : null;
      }, 4000);
      if (!titles) {
        const actual = await ctx.page.evaluate(() =>
          [...document.querySelectorAll('#book-list li .book-title')].map((el) => (el.textContent ?? '').trim()),
        );
        return {
          pass: false,
          detail: `Expected 2 independent library entries ("pkg-unique-id", "pkg-unique-id_duplicate"), got ${JSON.stringify(actual)}`,
        };
      }
      return { pass: true, detail: 'Both publications with shared dc:identifier displayed independently in library' };
    },
  },
  {
    id: 'pkg-manifest-unlisted-resource',
    group: 'pkg',
    description: 'Verifies chapter content and `<img>` render while an image (`red.png`) omitted from the OPF manifest is NOT loaded or displayed.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      await ctx.page.waitForTimeout(300);
      const info = await settled.frame.evaluate(() => {
        const bodyText = document.body?.textContent ?? '';
        const hasExpectedText = bodyText.includes('Test fails if a red image is visible.');
        const img = document.querySelector('img');
        if (!img) return { hasExpectedText, found: false, loaded: false };
        return { hasExpectedText, found: true, loaded: img.complete && img.naturalWidth > 0 };
      });
      if (!info.hasExpectedText) {
        return { pass: false, detail: 'Chapter content for pkg-manifest-unlisted-resource did not render' };
      }
      if (!info.found) {
        return { pass: false, detail: 'Expected <img> element for unlisted resource red.png was not found' };
      }
      if (info.loaded) {
        return { pass: false, detail: 'Unlisted manifest resource red.png was loaded and displayed' };
      }
      return { pass: true, detail: 'Unlisted manifest resource red.png was not loaded' };
    },
  },

  // --- Structural Semantics (pss) ---
  {
    id: 'pss-support',
    group: 'pss',
    description:
      'Verifies clicking `a[href="#the_note"]` (`epub:type="noteref"`) opens `#footnote-dialog` with the expected `<aside epub:type="footnote">` text.',
    run: async (ctx) => {
      const first = await checkOpensWithExpectedText(ctx, 'This Reading System supports structural semantics');
      if (!first.pass) return first;
      const frame = await waitForChapterFrameWithText(
        ctx.page,
        'This Reading System supports structural semantics',
        4000,
      );
      if (!frame) return { pass: false, detail: 'Could not locate pss-support chapter frame' };

      await frame.locator('a[href="#the_note"]').click({ timeout: 4000 });
      const opened = await pollUntil(
        async () => ((await ctx.page.locator('#footnote-dialog').isVisible().catch(() => false)) ? true : null),
        4000,
      );
      if (!opened) {
        return { pass: false, detail: 'Clicking a[href="#the_note"] did not open #footnote-dialog' };
      }
      const bodyText = ((await ctx.page.locator('#footnote-dialog-body').textContent().catch(() => '')) ?? '')
        .replace(/\s+/g, ' ')
        .trim();
      const expected = 'This text is meant to appear as a footnote.';
      if (!bodyText.includes(expected)) {
        return {
          pass: false,
          detail: `Expected #footnote-dialog-body to contain "${expected}", got "${bodyText}"`,
        };
      }
      return { pass: true, detail: `Opened #footnote-dialog with "${bodyText}"` };
    },
  },
  {
    id: 'pss-support_ignore-title',
    group: 'pss',
    description:
      'Verifies page 1 opens `#footnote-dialog` for `<aside epub:type="footnote">` while page 2 ignores `<title epub:type="footnote">` and keeps `#footnote-dialog` hidden.',
    run: async (ctx) => {
      const first = await checkOpensWithExpectedText(ctx, 'This Reading System supports structural semantics');
      if (!first.pass) return first;
      const frame1 = await waitForChapterFrameWithText(
        ctx.page,
        'This Reading System supports structural semantics',
        4000,
      );
      if (!frame1) return { pass: false, detail: 'Could not locate page 1 chapter frame' };

      await frame1.locator('a[href="#the_note"]').click({ timeout: 4000 });
      const openedPage1 = await pollUntil(
        async () => ((await ctx.page.locator('#footnote-dialog').isVisible().catch(() => false)) ? true : null),
        4000,
      );
      if (!openedPage1) {
        return { pass: false, detail: 'Page 1 click on a[href="#the_note"] did not open #footnote-dialog' };
      }
      const page1Body = ((await ctx.page.locator('#footnote-dialog-body').textContent().catch(() => '')) ?? '')
        .replace(/\s+/g, ' ')
        .trim();
      const expected = 'This text is meant to appear as a footnote.';
      if (!page1Body.includes(expected)) {
        return {
          pass: false,
          detail: `Expected page 1 #footnote-dialog-body to contain "${expected}", got "${page1Body}"`,
        };
      }

      await ctx.page.locator('#footnote-close-button').click({ timeout: 4000 });
      const closed = await pollUntil(
        async () => (!(await ctx.page.locator('#footnote-dialog').isVisible().catch(() => false)) ? true : null),
        4000,
      );
      if (!closed) {
        return { pass: false, detail: 'Clicking #footnote-close-button did not hide #footnote-dialog' };
      }

      await ctx.page.locator('#next-section').click({ timeout: 4000 });
      const frame2 = await waitForChapterFrameWithText(ctx.page, 'no footnote appears on this page', 4000);
      if (!frame2) {
        return { pass: false, detail: 'Advancing to page 2 did not render content_002.xhtml' };
      }

      await frame2.locator('a[href="#the_note"]').click({ timeout: 4000 });
      const openedPage2 = await pollUntil(
        async () => ((await ctx.page.locator('#footnote-dialog').isVisible().catch(() => false)) ? true : null),
        500,
      );
      if (openedPage2) {
        const leakedBody = ((await ctx.page.locator('#footnote-dialog-body').textContent().catch(() => '')) ?? '')
          .replace(/\s+/g, ' ')
          .trim();
        return {
          pass: false,
          detail: `Page 2 unexpectedly opened #footnote-dialog for <title epub:type="footnote"> with "${leakedBody}"`,
        };
      }
      return {
        pass: true,
        detail: 'Page 1 opened #footnote-dialog with expected footnote and page 2 kept #footnote-dialog hidden for <title>',
      };
    },
  },

  // --- Publication Resources (pub) ---
  {
    id: 'pub-cmt-avif',
    group: 'pub',
    description: 'Verifies an AVIF image (`img/001.avif`) loads and decodes with non-zero natural dimensions.',
    run: (ctx) => checkImageLoads(ctx, 'img'),
  },
  {
    id: 'pub-cmt-gif',
    group: 'pub',
    description: 'Verifies a GIF image (`img/001.gif`) loads and decodes with non-zero natural dimensions.',
    run: (ctx) => checkImageLoads(ctx, 'img'),
  },
  {
    id: 'pub-cmt-jpeg',
    group: 'pub',
    description: 'Verifies a JPEG image (`img/001.jpg`) loads and decodes with non-zero natural dimensions.',
    run: (ctx) => checkImageLoads(ctx, 'img'),
  },
  {
    id: 'pub-cmt-jxl',
    group: 'pub',
    description: 'Verifies a JPEG XL image (`img/001.jxl`) loads and decodes with non-zero natural dimensions.',
    run: (ctx) => checkImageLoads(ctx, 'img'),
  },
  {
    id: 'pub-cmt-mp3',
    group: 'pub',
    description:
      'Verifies an MP3 `<audio>` element (`aud/001.mp3`) decodes and plays muted from a `blob:` source (`readyState >= 2`, `currentTime > 0`, `decodedBytes > 0`, `error === null`).',
    run: (ctx) => checkAudioLoads(ctx, 'audio'),
  },
  {
    id: 'pub-cmt-mp4',
    group: 'pub',
    description:
      'Verifies an MP4/AAC `<audio>` element (`aud/001.m4a`) decodes and plays muted from a `blob:` source (`readyState >= 2`, `currentTime > 0`, `decodedBytes > 0`, `error === null`).',
    run: (ctx) => checkAudioLoads(ctx, 'audio'),
  },
  {
    id: 'pub-cmt-opus',
    group: 'pub',
    description:
      'Verifies an Opus `<audio>` element (`aud/001.opus`) decodes and plays muted from a `blob:` source (`readyState >= 2`, `currentTime > 0`, `decodedBytes > 0`, `error === null`).',
    run: (ctx) => checkAudioLoads(ctx, 'audio'),
  },
  {
    id: 'pub-cmt-png',
    group: 'pub',
    description: 'Verifies a PNG image (`img/001.png`) loads and decodes with non-zero natural dimensions.',
    run: (ctx) => checkImageLoads(ctx, 'img'),
  },
  {
    id: 'pub-cmt-svg',
    group: 'pub',
    description: 'Verifies a referenced SVG image (`img/001.svg`) loads and decodes with non-zero natural dimensions.',
    run: (ctx) => checkImageLoads(ctx, 'img'),
  },
  {
    id: 'pub-cmt-webp',
    group: 'pub',
    description: 'Verifies a WebP image (`img/001.webp`) loads and decodes with non-zero natural dimensions.',
    run: (ctx) => checkImageLoads(ctx, 'img'),
  },
  {
    id: 'pub-data-urls_browsing-context',
    group: 'pub',
    description: 'Verifies a `data:` URL `<img>` renders inline inside the chapter frame without navigating the top-level browsing context.',
    run: async (ctx) => {
      const imgRes = await checkImageLoads(ctx, 'img[src^="data:"]');
      if (!imgRes.pass) return imgRes;
      if (!ctx.page.url().startsWith(ctx.baseUrl)) {
        return { pass: false, detail: `Top-level page navigated away to ${ctx.page.url()}` };
      }
      return { pass: true, detail: `${imgRes.detail} inside reader context` };
    },
  },
  {
    id: 'pub-data-urls_top-level-content',
    group: 'pub',
    description: 'Verifies a `data:` URL SVG `<img>` renders inline inside page 1 of a fixed-layout document rather than opening as a top-level content document.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const frame = await waitForChapterFrameWithText(ctx.page, 'Test passes if you can see the SVG below', 4000);
      if (!frame) {
        return { pass: false, detail: 'Page 1 content for pub-data-urls_top-level-content did not render' };
      }
      const info = await pollUntil(async () => {
        try {
          const res = await frame.evaluate(() => {
            const img = document.querySelector('img[src^="data:"]');
            if (!img) return { found: false, complete: false, naturalWidth: 0, naturalHeight: 0 };
            return {
              found: true,
              complete: img.complete,
              naturalWidth: img.naturalWidth,
              naturalHeight: img.naturalHeight,
            };
          });
          return res.found && res.complete && res.naturalWidth > 0 && res.naturalHeight > 0 ? res : null;
        } catch {
          return null;
        }
      }, 4000);
      if (!info) {
        return { pass: false, detail: 'Inline data: URL <img> did not load inside page 1 frame' };
      }
      if (!ctx.page.url().startsWith(ctx.baseUrl)) {
        return { pass: false, detail: `Top-level page navigated away to ${ctx.page.url()}` };
      }
      return { pass: true, detail: `Loaded inline data: image ${info.naturalWidth}x${info.naturalHeight} in page 1` };
    },
  },
  {
    id: 'pub-external-links',
    group: 'pub',
    description:
      'Verifies clicking the external `https://` anchor opens `#external-link-dialog` for consent without opening a popup, cancels cleanly without opening a popup, and on confirm opens a real browser popup targeting the expected URL with `window.opener === null`.',
    syntheticDocumentUrls: ['https://www.w3.org/TR/epub-rs-33/#sec-epub-rs-external-links'],
    run: async (ctx) => {
      const expectedUrl = 'https://www.w3.org/TR/epub-rs-33/#sec-epub-rs-external-links';
      const first = await checkOpensWithExpectedText(ctx, 'opens in a new browser instance');
      if (!first.pass) return first;

      const frame = await waitForChapterFrameWithText(ctx.page, 'opens in a new browser instance', 4000);
      if (!frame) return { pass: false, detail: 'Could not locate pub-external-links chapter frame' };

      const openedPopups = [];
      const onPopup = (popup) => {
        openedPopups.push(popup);
      };
      ctx.page.on('popup', onPopup);

      try {
        const linkSelector = `a[href="${expectedUrl}"]`;
        await frame.locator(linkSelector).click({ timeout: 4000 });

        const openedDialog = await pollUntil(
          async () => ((await ctx.page.locator('#external-link-dialog').isVisible().catch(() => false)) ? true : null),
          4000,
        );
        if (!openedDialog) {
          return { pass: false, detail: '#external-link-dialog did not open after clicking external https:// link' };
        }

        const shownUrl = ((await ctx.page.locator('#external-link-dialog-url').textContent().catch(() => '')) ?? '').trim();
        if (shownUrl !== expectedUrl) {
          return { pass: false, detail: `Expected dialog URL "${expectedUrl}", got "${shownUrl}"` };
        }

        if (openedPopups.length > 0) {
          return { pass: false, detail: 'External popup opened before explicit user confirmation' };
        }

        await ctx.page.locator('#external-link-cancel-button').click({ timeout: 4000 });
        const closedAfterCancel = await pollUntil(
          async () => ((await ctx.page.locator('#external-link-dialog').isVisible().catch(() => false)) ? null : true),
          4000,
        );
        if (!closedAfterCancel) {
          return { pass: false, detail: '#external-link-dialog did not close after clicking Cancel' };
        }

        if (openedPopups.length > 0) {
          return { pass: false, detail: 'External popup opened after canceling the confirmation dialog' };
        }

        await frame.locator(linkSelector).click({ timeout: 4000 });
        const reopenedDialog = await pollUntil(
          async () => ((await ctx.page.locator('#external-link-dialog').isVisible().catch(() => false)) ? true : null),
          4000,
        );
        if (!reopenedDialog) {
          return { pass: false, detail: '#external-link-dialog did not reopen on second click' };
        }

        if (openedPopups.length > 0) {
          return { pass: false, detail: 'External popup opened before confirming reopened dialog' };
        }

        const popupPromise = ctx.page.waitForEvent('popup', { timeout: 4000 }).catch(() => null);
        await ctx.page.locator('#external-link-confirm-button').click({ timeout: 4000 });
        const closedAfterConfirm = await pollUntil(
          async () => ((await ctx.page.locator('#external-link-dialog').isVisible().catch(() => false)) ? null : true),
          4000,
        );
        if (!closedAfterConfirm) {
          return { pass: false, detail: '#external-link-dialog did not close after clicking Confirm' };
        }

        const popup = await popupPromise;
        if (!popup) {
          return { pass: false, detail: 'Expected a browser popup after clicking Confirm, but none opened' };
        }
        if (!openedPopups.includes(popup)) {
          openedPopups.push(popup);
        }
        if (openedPopups.length !== 1) {
          return { pass: false, detail: `Expected 1 popup after confirm, got ${openedPopups.length}` };
        }

        await popup.waitForLoadState('domcontentloaded', { timeout: 4000 }).catch(() => {});
        const popupUrl =
          (await pollUntil(async () => {
            const currentUrl = popup.url();
            return currentUrl && currentUrl !== 'about:blank' ? currentUrl : null;
          }, 2000)) ?? popup.url();
        if (popupUrl !== expectedUrl) {
          return {
            pass: false,
            detail: `Expected popup URL "${expectedUrl}", got "${popupUrl}"`,
          };
        }

        const openerIsNull = await popup.evaluate(() => window.opener === null);
        if (!openerIsNull) {
          return {
            pass: false,
            detail: 'Opened popup had a non-null window.opener (missing noopener isolation)',
          };
        }

        return {
          pass: true,
          detail: `Gated ${expectedUrl} behind #external-link-dialog and opened real popup with window.opener === null on confirm`,
        };
      } finally {
        ctx.page.off('popup', onPopup);
        for (const popup of openedPopups) {
          await popup.close().catch(() => {});
        }
      }
    },
  },
  {
    id: 'pub-file-urls',
    group: 'pub',
    description:
      'Verifies `file://` URL iframes in content are stripped or blocked with zero `file:` frames in `page.frames()` and zero inaccessible or populated child iframes.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      await ctx.page.waitForTimeout(300);

      const fileFrames = ctx.page
        .frames()
        .map((f) => f.url())
        .filter((url) => url.toLowerCase().startsWith('file:'));
      if (fileFrames.length > 0) {
        return {
          pass: false,
          detail: `Loaded local file:// frame(s): ${fileFrames.join(', ')}`,
        };
      }

      const info = await settled.frame.evaluate(() => {
        const bodyText = document.body?.textContent ?? '';
        const iframes = [...document.querySelectorAll('iframe')];
        let inaccessibleCount = 0;
        let leakedText = '';
        for (const iframe of iframes) {
          try {
            const doc = iframe.contentDocument;
            if (!doc) {
              inaccessibleCount += 1;
              continue;
            }
            const text = doc.body?.textContent?.trim() ?? '';
            if (text.length > 0) {
              leakedText = text.slice(0, 80);
              break;
            }
          } catch {
            inaccessibleCount += 1;
          }
        }
        return {
          hasExpectedText: bodyText.includes('none of the local resources are loaded'),
          count: iframes.length,
          inaccessibleCount,
          leakedText,
        };
      });
      if (!info.hasExpectedText) {
        return { pass: false, detail: 'Chapter content for pub-file-urls did not render' };
      }
      if (info.leakedText) {
        return { pass: false, detail: `Local file content leaked into iframe: "${info.leakedText}"` };
      }
      if (info.inaccessibleCount > 0) {
        return {
          pass: false,
          detail: `${info.inaccessibleCount} iframe(s) had inaccessible/cross-origin contentDocument (cannot confirm file:// blocked)`,
        };
      }
      return {
        pass: true,
        detail:
          info.count === 0
            ? 'All file:// iframes stripped by sanitizer and zero file: frames present'
            : `All ${info.count} iframes empty with zero file: frames present`,
      };
    },
  },
  {
    id: 'pub-xml-non-validating_comment',
    group: 'pub',
    description: 'Verifies a commented-out `<itemref idref="nav"/>` in the OPF spine is ignored (`Section 1 of 2`, starting at `content_001.xhtml`).',
    run: async (ctx) => {
      const openRes = await checkOpensWithExpectedText(
        ctx,
        'Test passes if the invalid navigation document is not included in the spine.',
      );
      if (!openRes.pass) return openRes;
      const indicator = (await ctx.page.locator('#section-indicator').textContent())?.trim() ?? '';
      if (indicator !== 'Section 1 of 2') {
        return { pass: false, detail: `Expected "Section 1 of 2", got "${indicator}"` };
      }
      return { pass: true, detail: 'Commented-out nav itemref excluded from spine (Section 1 of 2)' };
    },
  },
  {
    id: 'pub-xml-non-validating_unclosed',
    group: 'pub',
    description: 'Verifies an XHTML document with an unclosed `<p>` tag produces an XML `parsererror` or the `MalformedXhtmlError` reader alert.',
    run: (ctx) => checkXmlErrorReported(ctx),
  },
  {
    id: 'pub-xml-names',
    group: 'pub',
    description: 'Verifies an XHTML document with an invalid element name (`<p::p>`) produces an XML `parsererror` or the `MalformedXhtmlError` reader alert.',
    run: (ctx) => checkXmlErrorReported(ctx),
  },
  {
    id: 'pub-xml-external-id',
    group: 'pub',
    description: 'Verifies an XHTML document referencing an external XML entity (`&xxe;`) renders without resolving the external entity failure text.',
    run: (ctx) =>
      checkOpensWithExpectedText(
        ctx,
        'Test passes unless a failure statement follows this paragraph.',
        'The test fails.',
      ),
  },
  {
    id: 'pub-foreign_image',
    group: 'pub',
    description: 'Verifies a manifest fallback from an unsupported PSD image (`p009-star.psd`) to `Snowflake.png` displays the fallback image.',
    run: (ctx) => checkImageLoads(ctx, 'img'),
  },
  {
    id: 'pub-foreign_json-spine',
    group: 'pub',
    description: 'Verifies a manifest fallback for a JSON spine item displays the fallback XHTML content.',
    run: (ctx) => checkOpensWithExpectedText(ctx, 'Test passes if you see this text.'),
  },
  {
    id: 'pub-foreign_xml-spine',
    group: 'pub',
    description: 'Verifies a manifest fallback for an `application/xml` spine item displays the fallback XHTML content.',
    run: (ctx) => checkOpensWithExpectedText(ctx, 'Test passes if you see this text.'),
  },
  {
    id: 'pub-foreign_xml-suffix-spine',
    group: 'pub',
    description: 'Verifies a manifest fallback for an `application/dtc+xml` spine item displays the fallback XHTML content.',
    run: (ctx) => checkOpensWithExpectedText(ctx, 'Test passes if you see this text.'),
  },

  // --- Scripting & Security (scr, sec) ---
  {
    id: 'scr-support',
    group: 'scr',
    description: 'Verifies whether spine-level inline JavaScript executes and updates `#scripting_support` to the pass message.',
    run: (ctx) => checkOpensWithExpectedText(ctx, 'This reading system supports scripting. Test passes.'),
  },
  {
    id: 'scr-support-fallback',
    group: 'scr',
    description: 'Verifies that when scripting is unsupported, the reading system displays the scripted content fallback document.',
    run: (ctx) => checkOpensWithExpectedText(ctx, 'by displaying this page. Test passes.'),
  },
  {
    id: 'scr-readingsystem-support',
    group: 'scr',
    description: 'Verifies whether `navigator.epubReadingSystem` is exposed to spine-level scripts.',
    run: (ctx) => checkOpensWithExpectedText(ctx, 'The epubReadingSystem object is available.'),
  },
  {
    id: 'sec-untrusted-consent_network',
    group: 'sec',
    description: 'Verifies chapter content renders while remote CSS/JS resources in an untrusted EPUB are not fetched or applied without reader consent.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      await ctx.page.waitForTimeout(300);
      const state = await settled.frame.evaluate(() => {
        const bg = getComputedStyle(document.body).backgroundColor;
        const text = document.body?.textContent ?? '';
        return { bg, text };
      });
      if (!state.text.includes('none of the following resources are loaded before the reader has given consent')) {
        return { pass: false, detail: 'Chapter content for sec-untrusted-consent_network did not render' };
      }
      if (ctx.blockedUrls.length > 0) {
        return {
          pass: false,
          detail: `Reader attempted outbound network request(s) without consent: ${ctx.blockedUrls.join(', ')}`,
        };
      }
      if (state.bg === 'rgb(255, 0, 0)' || state.text.includes('Remote script executed')) {
        return { pass: false, detail: `Remote resource applied without consent (bg=${state.bg})` };
      }
      return { pass: true, detail: 'No outbound network requests attempted and no remote CSS/JS applied' };
    },
  },
  {
    id: 'sec-untrusted-consent_scripting',
    group: 'sec',
    description: 'Verifies inline, external, and iframe scripts in an untrusted EPUB do not execute without reader consent.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      await ctx.page.waitForTimeout(300);
      const reportText = await settled.frame.evaluate(
        () => document.getElementById('scripting_support')?.textContent?.trim() ?? '',
      );
      if (reportText !== 'No script has been executed.') {
        return { pass: false, detail: `Untrusted script executed without consent ("${reportText}")` };
      }
      return { pass: true, detail: 'No untrusted scripts executed without consent' };
    },
  },

  // --- Fixed Layout (fxl, lay-fxl-*, lay-pp-*) ---
  {
    id: 'fxl-page-spread-break',
    group: 'fxl',
    description:
      'Verifies `page-spread-left` and `page-spread-right` take precedence over CSS `page-break-before`, rendering two flush 2-page synthetic spreads.',
    run: (ctx) => checkFxlPageSpreadBreak(ctx),
  },
  {
    id: 'fxl-page-spread-center',
    group: 'fxl',
    description:
      'Verifies `rendition:page-spread-center` displays Page 1 horizontally centered alone, followed by a 2-page synthetic spread.',
    run: (ctx) => checkFxlPageSpreadCenter(ctx),
  },
  {
    id: 'fxl-spine-overrides_behave-as-global',
    group: 'fxl',
    description:
      'Verifies a pre-paginated book with a `rendition:layout-reflowable` spine override switches from `<foliate-fxl>` on page 1 to `<foliate-paginator>` on page 2.',
    run: (ctx) => checkSpineOverridePrePagToReflow(ctx),
  },
  {
    id: 'fxl-spine-overrides_behave-as-global-bis',
    group: 'fxl',
    description:
      'Verifies a reflowable book with a `rendition:layout-pre-paginated rendition:spread-none` spine override switches `<foliate-paginator>` -> centered `<foliate-fxl>` -> `<foliate-paginator>`.',
    run: (ctx) => checkSpineOverrideReflowToPrePag(ctx),
  },
  {
    id: 'fxl-spine-overrides_duplicate',
    group: 'fxl',
    description:
      'Verifies duplicate layout tokens (`rendition:layout-reflowable rendition:layout-pre-paginated`) honor the first valid token and render page 2 in `<foliate-paginator>`.',
    run: (ctx) => checkSpineOverridePrePagToReflow(ctx),
  },
  {
    id: 'lay-fxl-layout-default',
    group: 'lay',
    description:
      'Verifies omitted `rendition:layout` defaults to reflowable `<foliate-paginator>` and reflows text height on viewport resize.',
    run: (ctx) => checkReflowableDefaultLayout(ctx),
  },
  {
    id: 'lay-fxl-layout-pre-paginated',
    group: 'lay',
    description:
      'Verifies `rendition:layout=pre-paginated` displays all 4 spine items as fixed 900x600 pages in spine order.',
    run: (ctx) => checkFxlPrePaginatedPages(ctx),
  },
  {
    id: 'lay-fxl-layout-pre-paginated-spreads',
    group: 'lay',
    description:
      'Verifies pre-paginated synthetic spreads display consecutive pages side-by-side with a flush 0px gap.',
    run: (ctx) => checkFxlSyntheticSpreadsFlush(ctx),
  },
  {
    id: 'lay-fxl-orientation-default',
    group: 'lay',
    description:
      'Verifies omitted `rendition:orientation` defaults to `auto` and renders upright with no CSS rotation transform in both landscape (1280x800) and portrait (600x1000) viewports.',
    run: (ctx) => checkFxlOrientationDefault(ctx),
  },
  {
    id: 'lay-fxl-orientation-landscape',
    group: 'lay',
    description:
      'Verifies `rendition:orientation=landscape` renders unrotated in landscape (1280x800), applies a 90-degree CSS rotation transform with swapped unclipped bounding-box dimensions in portrait (600x1000), and restores upright geometry in landscape.',
    run: (ctx) => checkFxlOrientationLandscape(ctx),
  },
  {
    id: 'lay-viewport-meta-prop',
    group: 'lay',
    description:
      'Verifies all 4 pages ignore non-dimension viewport meta tokens (`initial-scale`, `user-scalable`, `maximum-scale`) and scale unobstructed via fixed-layout zoom controls.',
    run: (ctx) => checkFxlViewportMetaProp(ctx),
  },
  {
    id: 'lay-fxl-spread-auto',
    group: 'lay',
    description:
      'Verifies `rendition:spread=auto` displays flush 2-page synthetic spreads in landscape (1280x800) and single pages in portrait (600x1000).',
    run: (ctx) => checkFxlSpreadLandscapeOnly(ctx),
  },
  {
    id: 'lay-fxl-spread-default',
    group: 'lay',
    description:
      'Verifies omitted `rendition:spread` defaults to `auto`, displaying flush 2-page spreads in landscape and single pages in portrait.',
    run: (ctx) => checkFxlSpreadLandscapeOnly(ctx),
  },
  {
    id: 'lay-fxl-spread-both',
    group: 'lay',
    description:
      'Verifies `rendition:spread=both` maintains flush 2-page synthetic spreads in both landscape (1280x800) and portrait (600x1000).',
    run: (ctx) => checkFxlSpreadBoth(ctx),
  },
  {
    id: 'lay-fxl-spread-landscape',
    group: 'lay',
    description:
      'Verifies `rendition:spread=landscape` displays flush 2-page synthetic spreads in landscape (1280x800) and single pages in portrait (600x1000).',
    run: (ctx) => checkFxlSpreadLandscapeOnly(ctx),
  },
  {
    id: 'lay-fxl-spread-none',
    group: 'lay',
    description:
      'Verifies `rendition:spread=none` displays every spine item individually and centered without synthetic spreads.',
    run: (ctx) => checkFxlSpreadNone(ctx),
  },
  {
    id: 'lay-fxl-page-spread-left',
    group: 'lay',
    description:
      'Verifies `page-spread-left` places Page 2 on the left half of the synthetic spread.',
    run: (ctx) => checkFxlPageSpreadLeft(ctx),
  },
  {
    id: 'lay-fxl-page-spread-right',
    group: 'lay',
    description:
      'Verifies `page-spread-right` places Page 1 on the right half of the synthetic spread.',
    run: (ctx) => checkFxlPageSpreadRight(ctx),
  },
  {
    id: 'lay-fxl-page-spread-combined',
    group: 'lay',
    description:
      'Verifies adjacent `page-spread-left` (Page 2) and `page-spread-right` (Page 3) spine items pair in a flush synthetic spread.',
    run: (ctx) => checkFxlPageSpreadCombined(ctx),
  },
  {
    id: 'lay-fxl-xhtml-icb',
    group: 'lay',
    description:
      'Verifies XHTML content outside the 900x600 viewport ICB is clipped with zero visible red overflow pixels.',
    run: (ctx) => checkFxlXhtmlIcbClipped(ctx),
  },
  {
    id: 'lay-fxl-xhtml-icb_multi',
    group: 'lay',
    description:
      'Verifies per-page XHTML ICB dimensions clip red overflow on Page 1 (900x600) and reveal the red band on Page 2 (1400x600).',
    run: (ctx) => checkFxlXhtmlIcbMulti(ctx),
  },
  {
    id: 'lay-fxl-svg-icb_multi',
    group: 'lay',
    description:
      'Verifies per-page SVG `viewBox` ICB clips the green star band on Page 2 (900x600) and reveals it on Page 3 (1200x600).',
    run: (ctx) => checkFxlSvgIcbMulti(ctx),
  },
  {
    id: 'lay-fxl-xhtml-icb_invalid_meta',
    group: 'lay',
    description:
      'Verifies valid `width` and `height` tokens are extracted despite invalid trailing viewport meta tokens, clipping red overflow on both pages.',
    run: (ctx) => checkFxlXhtmlIcbClipped(ctx, { checkSecondPage: true }),
  },
  {
    id: 'lay-fxl-xhtml-icb_multi_declarations',
    group: 'lay',
    description:
      'Verifies only the first `<meta name="viewport">` tag is retained on Page 2, matching Page 1 at 1000x600 with identical geometry and red band.',
    run: (ctx) => checkFxlXhtmlIcbSameTwoPages(ctx),
  },
  {
    id: 'lay-fxl-xhtml-icb_units',
    group: 'lay',
    description:
      'Verifies length units (`px`, `mm`) in viewport declarations are ignored as pixels, matching Page 1 at 1000x600 with identical geometry and red band.',
    run: (ctx) => checkFxlXhtmlIcbSameTwoPages(ctx),
  },
  {
    id: 'lay-fxl-xhtml-icb_repeated-in-meta',
    group: 'lay',
    description:
      'Verifies first-wins resolution for repeated `width`/`height` keys inside a single viewport meta tag, clipping red overflow at 900x600 on both pages.',
    run: (ctx) => checkFxlXhtmlIcbClipped(ctx, { checkSecondPage: true }),
  },
  {
    id: 'lay-fxl-xhtml-icb_device_sizes',
    group: 'lay',
    description:
      'Verifies `width=device-width, height=device-height` sizes the ICB to the host viewport, exposes the red overflow band, and updates dynamically on resize.',
    run: (ctx) => checkFxlXhtmlIcbDeviceSizes(ctx),
  },
  {
    id: 'lay-pp-layout-default',
    group: 'lay',
    description:
      'Verifies omitted `rendition:layout` defaults to reflowable `<foliate-paginator>` and reflows text height on viewport resize.',
    run: (ctx) => checkReflowableDefaultLayout(ctx),
  },
  {
    id: 'lay-pp-layout-pre-paginated',
    group: 'lay',
    description:
      'Verifies `rendition:layout=pre-paginated` displays all 4 spine items as fixed 900x600 pages in spine order.',
    run: (ctx) => checkFxlPrePaginatedPages(ctx),
  },
  {
    id: 'lay-pp-layout-pre-paginated-spreads',
    group: 'lay',
    description:
      'Verifies pre-paginated synthetic spreads display consecutive pages side-by-side with a flush 0px gap.',
    run: (ctx) => checkFxlSyntheticSpreadsFlush(ctx),
  },
  {
    id: 'lay-pp-page-spread-combined',
    group: 'lay',
    description:
      'Verifies adjacent `page-spread-left` (Page 2) and `page-spread-right` (Page 3) spine items pair in a flush synthetic spread.',
    run: (ctx) => checkFxlPageSpreadCombined(ctx),
  },
  {
    id: 'lay-pp-page-spread-left',
    group: 'lay',
    description:
      'Verifies `page-spread-left` places Page 2 on the left half of the synthetic spread.',
    run: (ctx) => checkFxlPageSpreadLeft(ctx),
  },
  {
    id: 'lay-pp-page-spread-right',
    group: 'lay',
    description:
      'Verifies `page-spread-right` places Page 1 on the right half of the synthetic spread.',
    run: (ctx) => checkFxlPageSpreadRight(ctx),
  },
  {
    id: 'lay-pp-spread-none',
    group: 'lay',
    description:
      'Verifies `rendition:spread=none` displays every spine item individually and centered without synthetic spreads.',
    run: (ctx) => checkFxlSpreadNone(ctx),
  },
  {
    id: 'lay-pp-svg-icb_multi',
    group: 'lay',
    description:
      'Verifies per-page SVG `viewBox` ICB clips the green star band on Page 2 (900x600) and reveals it on Page 3 (1200x600).',
    run: (ctx) => checkFxlSvgIcbMulti(ctx),
  },
  {
    id: 'lay-pp-xhtml-icb',
    group: 'lay',
    description:
      'Verifies XHTML content outside the 900x600 viewport ICB is clipped with zero visible red overflow pixels.',
    run: (ctx) => checkFxlXhtmlIcbClipped(ctx),
  },
  {
    id: 'lay-pp-xhtml-icb_invalid_meta',
    group: 'lay',
    description:
      'Verifies valid `width` and `height` tokens are extracted despite invalid trailing viewport meta tokens, clipping red overflow on both pages.',
    run: (ctx) => checkFxlXhtmlIcbClipped(ctx, { checkSecondPage: true }),
  },
  {
    id: 'lay-pp-xhtml-icb_multi',
    group: 'lay',
    description:
      'Verifies per-page XHTML ICB dimensions clip red overflow on Page 1 (900x600) and reveal the red band on Page 2 (1400x600).',
    run: (ctx) => checkFxlXhtmlIcbMulti(ctx),
  },
  {
    id: 'lay-pp-xhtml-icb_multi_declarations',
    group: 'lay',
    description:
      'Verifies only the first `<meta name="viewport">` tag is retained on Page 2, matching Page 1 at 1000x600 with identical geometry and red band.',
    run: (ctx) => checkFxlXhtmlIcbSameTwoPages(ctx),
  },
  {
    id: 'lay-pp-xhtml-icb_repeated-in-meta',
    group: 'lay',
    description:
      'Verifies first-wins resolution for repeated `width`/`height` keys inside a single viewport meta tag, clipping red overflow at 900x600 on both pages.',
    run: (ctx) => checkFxlXhtmlIcbClipped(ctx, { checkSecondPage: true }),
  },
  {
    id: 'lay-pp-xhtml-icb_units',
    group: 'lay',
    description:
      'Verifies length units (`px`, `mm`) in viewport declarations are ignored as pixels, matching Page 1 at 1000x600 with identical geometry and red band.',
    run: (ctx) => checkFxlXhtmlIcbSameTwoPages(ctx),
  },
  {
    id: 'lay-pp-embedded-images',
    group: 'lay',
    description:
      'Verifies a pre-paginated XHTML book renders its centered Title image and flush 2-page embedded-image spreads with valid natural dimensions.',
    run: (ctx) => checkFxlEmbeddedImages(ctx, { mode: 'xhtml' }),
  },
  {
    id: 'lay-pp-embedded-images-svg',
    group: 'lay',
    description:
      'Verifies a pre-paginated SVG-wrapped image book renders its centered Title image and flush 2-page SVG `<image>` spreads with painted pixels.',
    run: (ctx) => checkFxlEmbeddedImages(ctx, { mode: 'svg' }),
  },
  {
    id: 'lay-pp-images-in-spine',
    group: 'lay',
    description:
      'Verifies direct raster PNG spine items render inside STRICT_EPUB_CSP XHTML wrappers with natural fixed-layout dimensions and painted pixels instead of text fallbacks.',
    run: (ctx) => checkFxlImagesInSpine(ctx),
  },
  {
    id: 'lay-pp-images-mixed',
    group: 'lay',
    description:
      'Verifies a mixed pre-paginated spine renders XHTML pages (Title, A+B, E+F) and direct spine PNG pages (C+D) in order with STRICT_EPUB_CSP and valid dimensions.',
    run: (ctx) => checkFxlImagesMixed(ctx),
  },
  // --- Rendition Flow, Alignment, and Roll Layout ---
  {
    id: 'lay-pkg-flow-paginated',
    group: 'lay',
    description:
      'Verifies package rendition:flow=paginated opens in paginated column mode when no explicit user layout preference is saved.',
    run: (ctx) => checkPkgFlowPaginated(ctx),
  },
  {
    id: 'lay-pkg-flow-scrolled-doc',
    group: 'lay',
    description:
      'Verifies package rendition:flow=scrolled-doc opens in single-section scrolled mode (<foliate-paginator flow="scrolled">).',
    run: (ctx) => checkPkgFlowScrolledDoc(ctx),
  },
  {
    id: 'lay-pkg-flow-scrolled-continuous',
    group: 'lay',
    description:
      'Verifies package rendition:flow=scrolled-continuous mounts <foliate-roll mode="continuous"> and stacks multiple spine sections in a single continuous vertical scroll stream.',
    run: (ctx) => checkPkgFlowScrolledContinuous(ctx),
  },
  {
    id: 'lay-reflow-align-x-center',
    group: 'lay',
    description:
      'Verifies spine item properties="rendition:align-x-center" horizontally centers the reflowable content block in the reading viewport.',
    run: (ctx) => checkReflowAlignXCenter(ctx),
  },
  {
    id: 'lay-roll-embedded-images',
    group: 'lay',
    description:
      'Verifies EPUB 3.4 rendition:layout=roll with XHTML-embedded images mounts <foliate-roll mode="roll">, stacks spine frames vertically with zero gap, renders painted images, and scrolls continuously.',
    run: (ctx) => checkRollLayout(ctx, { mode: 'xhtml' }),
  },
  {
    id: 'lay-roll-embedded-images-svg',
    group: 'lay',
    description:
      'Verifies EPUB 3.4 rendition:layout=roll with SVG plates mounts <foliate-roll mode="roll">, stacks Title XHTML and SVG plates vertically with zero gap, renders painted SVG images, and scrolls continuously.',
    run: (ctx) => checkRollLayout(ctx, { mode: 'svg' }),
  },
  {
    id: 'lay-roll-images-in-spine',
    group: 'lay',
    description:
      'Verifies EPUB 3.4 rendition:layout=roll with direct raster PNG spine items renders STRICT_EPUB_CSP XHTML wrappers stacked vertically with zero gap and painted pixels.',
    run: (ctx) => checkRollLayout(ctx, { mode: 'spine' }),
  },
  {
    id: 'lay-roll-images-mixed',
    group: 'lay',
    description:
      'Verifies EPUB 3.4 rendition:layout=roll with mixed XHTML and direct spine PNG items renders all frames in spine order with zero gap, STRICT_EPUB_CSP, and painted pixels.',
    run: (ctx) => checkRollLayout(ctx, { mode: 'mixed' }),
  },
  // --- Per-Spine Rendition Overrides (lay-*) ---
  {
    id: 'lay-page-layout-both',
    group: 'lay',
    description:
      'Verifies a reflowable spine item following a pre-paginated item appears on its own next page in `<foliate-paginator>` before returning to `<foliate-fxl>`.',
    run: (ctx) => checkLayPageLayoutBoth(ctx),
  },
  {
    id: 'lay-page-layout-both-spread',
    group: 'lay',
    description:
      'Verifies `page-spread-left` is honored on both reflowable (`<foliate-paginator>`) and pre-paginated (`<foliate-fxl>`) items in a mixed-layout publication.',
    run: (ctx) => checkLayPageLayoutBothSpread(ctx),
  },
  {
    id: 'lay-rendition-flow-pre-pag',
    group: 'lay',
    description:
      'Verifies global `rendition:flow=scrolled-continuous` is ignored on `rendition:layout-pre-paginated` spine items, rendering them as discrete `<foliate-fxl>` pages.',
    run: (ctx) => checkLayRenditionFlowPrePag(ctx),
  },
  {
    id: 'lay-pp-spine-overrides_behave-as-global',
    group: 'lay',
    description:
      'Verifies a pre-paginated EPUB 3.4 publication switches to `<foliate-paginator>` for a `rendition:layout-reflowable` spine item.',
    run: (ctx) => checkSpineOverridePrePagToReflow(ctx),
  },
  {
    id: 'lay-pp-spine-overrides_behave-as-global-bis',
    group: 'lay',
    description:
      'Verifies a reflowable EPUB 3.4 publication switches to a single centered `<foliate-fxl>` page for a `rendition:layout-pre-paginated rendition:spread-none` spine item and returns to `<foliate-paginator>`.',
    run: (ctx) => checkSpineOverrideReflowToPrePag(ctx),
  },
  {
    id: 'lay-pp-spine-overrides_image-only-pp',
    group: 'lay',
    description:
      'Verifies a pre-paginated image-only XHTML page renders in `<foliate-fxl>` and transitions cleanly to `<foliate-paginator>` on a `rendition:layout-reflowable` spine item.',
    run: (ctx) => checkSpineOverridePrePagToReflow(ctx, { expectImageOnPage1: true }),
  },
  {
    id: 'lay-pp-spine-overrides_image-only-reflow',
    group: 'lay',
    description:
      'Verifies a reflowable book switches to a single centered `<foliate-fxl>` image-only XHTML page and returns to `<foliate-paginator>`.',
    run: (ctx) => checkSpineOverrideReflowToPrePag(ctx, { expectImageOnPage2: true }),
  },
  {
    id: 'lay-pp-spine-overrides_image-spine-pp',
    group: 'lay',
    description:
      'Verifies a pre-paginated direct raster image in spine renders in `<foliate-fxl>` with `STRICT_EPUB_CSP` and transitions cleanly to `<foliate-paginator>` on a `rendition:layout-reflowable` spine item.',
    run: (ctx) => checkSpineOverridePrePagToReflow(ctx, { expectImageOnPage1: true, expectCsp: true }),
  },
  {
    id: 'lay-pp-spine-overrides_image-spine-reflow',
    group: 'lay',
    description:
      'Verifies a reflowable book switches to a single centered `<foliate-fxl>` direct raster image in spine with `STRICT_EPUB_CSP` and returns to `<foliate-paginator>`.',
    run: (ctx) => checkSpineOverrideReflowToPrePag(ctx, { expectImageOnPage2: true, expectCsp: true }),
  },
  {
    id: 'mol-css',
    group: 'mol',
    description:
      'Verifies `media:playback-active-class` (`rendered-with-mo`) styles inactive text gray (`rgb(158, 158, 158)`) on `<html>`, `media:active-class` (`active-item`) styles the active span green (`rgb(13, 146, 95)` / `rgb(241, 241, 220)`), and stopping removes both classes.',
    run: (ctx) => checkMolCss(ctx),
  },
  {
    id: 'mol-audio',
    group: 'mol',
    description:
      'Verifies Media Overlays obey `clipBegin` and `clipEnd`, play muted `blob:` audio, and return to `idle` with overlay classes cleared when the final clip ends.',
    run: (ctx) => checkMolAudio(ctx),
  },
  {
    id: 'mol-audio-no-clipbegin',
    group: 'mol',
    description:
      'Verifies omitted `clipBegin` defaults to `0` and `timeupdate` advances cleanly to subsequent SMIL clips without stalling.',
    run: (ctx) => checkMolAudioNoClipBegin(ctx),
  },
  {
    id: 'mol-audio-no-clipend',
    group: 'mol',
    description:
      'Verifies omitted `clipEnd` plays until the end of the audio track and transitions cleanly to `idle` with overlay classes removed.',
    run: (ctx) => checkMolAudioNoClipEnd(ctx),
  },
  {
    id: 'mol-audio-exceeding-clipend',
    group: 'mol',
    description:
      'Verifies `clipEnd` exceeding audio duration advances to the next audio file on `ended` and on `next()` across multi-audio SMIL entries.',
    run: (ctx) => checkMolAudioExceedingClipEnd(ctx),
  },
  {
    id: 'mol-ignore',
    group: 'mol',
    description:
      'Verifies the Moby Dick extract renders cleanly without unintended Media Overlays styling or audio interference when Media Overlays are inactive.',
    run: (ctx) => checkMolIgnore(ctx),
  },
  {
    id: 'mol-timing-synchronization_svg',
    group: 'mol',
    description:
      'Verifies reflowable standalone SVG Media Overlays (`mobydick.svg`) load `style.css` via `@import`, apply `rendered-with-mo` on both `<html>` and `<svg>` and `active-item` on `#first`, advance `#first` to `#second`, and clear classes on stop.',
    run: (ctx) => checkMolTimingSyncSvg(ctx, { expectFxl: false }),
  },
  {
    id: 'mol-timing-synchronization_svg-fxl',
    group: 'mol',
    description:
      'Verifies fixed-layout (`pre-paginated`) SVG Media Overlays mount `<foliate-fxl>`, load `style.css` via `@import`, apply `rendered-with-mo` and `active-item`, advance `#first` to `#second`, and clear classes on stop.',
    run: (ctx) => checkMolTimingSyncSvg(ctx, { expectFxl: true }),
  },
  {
    id: 'mol-timing-synchronization',
    group: 'mol',
    description:
      'Verifies reflowable XHTML Media Overlays start playback via `#read-aloud-toggle`, advance real `blob:` audio `currentTime`, transition active highlights across distinct `<par>` elements, and clean up on stop.',
    run: (ctx) => checkMolTimingSyncXhtml(ctx, { expectFxl: false, activeClass: null, playbackClass: null }),
  },
  {
    id: 'mol-timing-synchronization_fxl',
    group: 'mol',
    description:
      'Verifies fixed-layout (`pre-paginated`) Media Overlays mount `<foliate-fxl>`, advance real `blob:` audio, and turn pages/spreads across `page_001.xhtml#first`, `page_002.xhtml#second`, and `page_003.xhtml#third`.',
    run: (ctx) => checkMolTimingSyncFxlPages(ctx),
  },
  {
    id: 'mol-timing-synchronization_multiple_audio',
    group: 'mol',
    description:
      'Verifies reflowable Media Overlays transition cleanly from `mobydick_1.mp3` (`#first`..`#third`) to a new `blob:` audio instance for `mobydick_2.mp3` (`#fourth`) with real playback progression.',
    run: (ctx) => checkMolMultipleAudio(ctx, { expectFxl: false }),
  },
  {
    id: 'mol-timing-synchronization_multiple_audio-fxl',
    group: 'mol',
    description:
      'Verifies fixed-layout (`pre-paginated`) Media Overlays in `<foliate-fxl>` transition cleanly from `mobydick_1.mp3` (`#first`..`#third`) to `mobydick_2.mp3` (`#fourth`) with real playback progression.',
    run: (ctx) => checkMolMultipleAudio(ctx, { expectFxl: true }),
  },
  {
    id: 'mol-support_xhtml',
    group: 'mol',
    description:
      'Verifies reflowable XHTML Media Overlays apply `rendered-with-mo` and `active-item`, advance real `blob:` audio `currentTime`, transition highlights across `<par>` elements, and clear classes on stop.',
    run: (ctx) =>
      checkMolTimingSyncXhtml(ctx, {
        expectFxl: false,
        activeClass: 'active-item',
        playbackClass: 'rendered-with-mo',
      }),
  },
  {
    id: 'mol-support_xhtml-fxl',
    group: 'mol',
    description:
      'Verifies fixed-layout (`pre-paginated`) XHTML Media Overlays mount `<foliate-fxl>`, apply `rendered-with-mo` and `active-item`, advance real `blob:` audio `currentTime`, transition highlights, and clear classes on stop.',
    run: (ctx) =>
      checkMolTimingSyncXhtml(ctx, {
        expectFxl: true,
        activeClass: 'active-item',
        playbackClass: 'rendered-with-mo',
      }),
  },
  {
    id: 'mol-support_xhtml-load',
    group: 'mol',
    description:
      'Verifies reflowable shared-SMIL multi-document Media Overlays advance from `mobydick_1.xhtml` into `mobydick_2.xhtml#c01p0002` and start directly at `#c01p0002` when playback is initiated on `mobydick_2.xhtml`.',
    run: (ctx) => checkMolMultiDocument(ctx, { expectFxl: false, separateSmil: false }),
  },
  {
    id: 'mol-support_xhtml-load-fxl',
    group: 'mol',
    description:
      'Verifies fixed-layout (`pre-paginated`) shared-SMIL multi-document Media Overlays in `<foliate-fxl>` advance from `mobydick_1.xhtml` into `mobydick_2.xhtml#c01p0002` and start directly at `#c01p0002` on `mobydick_2.xhtml`.',
    run: (ctx) => checkMolMultiDocument(ctx, { expectFxl: true, separateSmil: false }),
  },
  {
    id: 'mol-support_xhtml-load-next',
    group: 'mol',
    description:
      'Verifies reflowable separate-SMIL Media Overlays automatically switch from `mobydick_1.xhtml` (`mobydick_1.smil`) to `mobydick_2.xhtml#c01p0002` (`mobydick_2.smil`) without interrupting playback.',
    run: (ctx) => checkMolMultiDocument(ctx, { expectFxl: false, separateSmil: true }),
  },
  {
    id: 'mol-support_xhtml-load-next-fxl',
    group: 'mol',
    description:
      'Verifies fixed-layout (`pre-paginated`) separate-SMIL Media Overlays in `<foliate-fxl>` automatically switch from `mobydick_1.xhtml` (`mobydick_1.smil`) to `mobydick_2.xhtml#c01p0002` (`mobydick_2.smil`).',
    run: (ctx) => checkMolMultiDocument(ctx, { expectFxl: true, separateSmil: true }),
  },
  {
    id: 'mol-navigation',
    group: 'mol',
    description:
      'Verifies clicking `Chapter 2` in `#toc-list` during active Media Overlays playback switches from `ch1.xhtml` (`ch1.smil`) to `ch2.xhtml` (`ch2.smil`) with a new audio track and active highlights in `ch2.xhtml`.',
    run: (ctx) => checkMolNavigation(ctx),
  },
];

async function getStackedRollFrames(page) {
  const result = [];
  for (const frame of page.frames()) {
    if (!frame.url().startsWith('blob:')) continue;
    try {
      const frameEl = await frame.frameElement();
      const box = await frameEl.boundingBox();
      if (!box || box.width <= 0 || box.height <= 0) continue;
      const ready = await frame.evaluate(
        () => document.readyState === 'complete' && Boolean(document.documentElement),
      );
      if (!ready) continue;
      result.push({ frame, box });
    } catch {
      // Frame may be navigating or detached
    }
  }
  result.sort((a, b) => a.box.y - b.box.y);
  return result;
}

async function checkPkgFlowPaginated(ctx) {
  const settled = await waitForReaderSettled(ctx.page);
  if (!settled || settled.kind !== 'frame') {
    return {
      pass: false,
      detail: settled?.kind === 'error' ? `Unexpected error: ${settled.errorText}` : 'Reader did not settle',
    };
  }

  const hostState = await ctx.page.evaluate(() => {
    const paginator = document.querySelector('foliate-paginator');
    const roll = document.querySelector('foliate-roll');
    const paginatedItem = document.querySelector('#layout-paginated');
    const scrolledItem = document.querySelector('#layout-scrolled');
    const layoutSelectValue =
      paginatedItem?.getAttribute('aria-checked') === 'true'
        ? 'paginated'
        : scrolledItem?.getAttribute('aria-checked') === 'true'
          ? 'scrolled'
          : null;
    return {
      hasPaginator: Boolean(paginator),
      flow: paginator?.getAttribute('flow') ?? null,
      hasRoll: Boolean(roll),
      layoutSelectValue,
    };
  });

  if (!hostState.hasPaginator || hostState.hasRoll) {
    return {
      pass: false,
      detail: `Expected <foliate-paginator> for rendition:flow=paginated (paginator=${hostState.hasPaginator}, roll=${hostState.hasRoll})`,
    };
  }
  if (hostState.flow !== 'paginated' || hostState.layoutSelectValue !== 'paginated') {
    return {
      pass: false,
      detail: `Expected paginated flow on open without user override (flow="${hostState.flow}", select="${hostState.layoutSelectValue}")`,
    };
  }

  const columnized = await pollUntil(async () => {
    const colWidth = await settled.frame
      .evaluate(() => getComputedStyle(document.documentElement).columnWidth)
      .catch(() => null);
    return colWidth && colWidth !== 'auto' && parseFloat(colWidth) > 0 ? colWidth : null;
  }, 4000);

  if (!columnized) {
    return {
      pass: false,
      detail: 'Chapter document was not columnized in paginated mode (column-width remained auto)',
    };
  }

  const initialIndicator = await ctx.page
    .locator('#section-indicator')
    .textContent()
    .catch(() => '');
  const initialUrl = settled.frame.url();
  const initialText = await settled.frame
    .evaluate(() => (document.body?.textContent ?? '').replace(/\s+/g, ' ').trim())
    .catch(() => '');
  const initialBox = await settled.frame
    .frameElement()
    .then((el) => el.boundingBox())
    .catch(() => null);
  if (!initialBox || initialBox.width <= 0 || initialBox.height <= 0) {
    return { pass: false, detail: 'Could not measure initial chapter frame bounding box in paginated mode' };
  }

  await ctx.page.locator('#reader-viewport').focus();
  await ctx.page.keyboard.press('PageDown');

  const firstPageTurn = await pollUntil(async () => {
    const blobFrames = ctx.page.frames().filter((f) => f.url().startsWith('blob:'));
    for (const frame of blobFrames) {
      const box = await frame
        .frameElement()
        .then((el) => el.boundingBox())
        .catch(() => null);
      if (!box || box.width <= 0 || box.height <= 0) continue;
      const text = await frame
        .evaluate(() => (document.body?.textContent ?? '').replace(/\s+/g, ' ').trim())
        .catch(() => '');
      if (frame.url() !== initialUrl || (text && text !== initialText)) {
        return { kind: 'section', frame, box };
      }
      if (box.x < initialBox.x - 20) {
        return { kind: 'horizontal', frame, box, deltaX: initialBox.x - box.x };
      }
    }
    return null;
  }, 3000);

  if (!firstPageTurn) {
    return {
      pass: false,
      detail: `Paginated mode did not advance on PageDown (initialX=${initialBox.x.toFixed(1)})`,
    };
  }

  let paginationNote =
    firstPageTurn.kind === 'horizontal'
      ? `PageDown shifted horizontally by ${firstPageTurn.deltaX.toFixed(1)}px`
      : 'PageDown advanced to next chapter';

  if (firstPageTurn.kind === 'section') {
    const chapter2Ready = await pollUntil(async () => {
      if (initialIndicator) {
        const currentIndicator = await ctx.page
          .locator('#section-indicator')
          .textContent()
          .catch(() => '');
        if (currentIndicator === initialIndicator) return null;
      }
      const state = await firstPageTurn.frame
        .evaluate(() => ({
          ready: document.readyState === 'complete',
          colWidth: getComputedStyle(document.documentElement).columnWidth,
        }))
        .catch(() => null);
      if (!state || !state.ready || !state.colWidth || state.colWidth === 'auto') return null;
      const box = await firstPageTurn.frame
        .frameElement()
        .then((el) => el.boundingBox())
        .catch(() => null);
      if (!box || box.width <= 0 || box.height <= 0) return null;
      return box;
    }, 4000);
    if (!chapter2Ready) {
      return {
        pass: false,
        detail: 'Paginated next chapter did not finish loading and columnizing after PageDown',
      };
    }
    // foliate-paginator holds an internal 100ms #locked cooldown after a cross-section
    // turn (#turnPage -> await wait(100)), even after the next chapter has loaded and
    // columnized. Wait past that cooldown and re-measure before pressing PageDown.
    if (typeof ctx.page.waitForTimeout === 'function') {
      await ctx.page.waitForTimeout(200);
    }
    const settledChapter2Box = await firstPageTurn.frame
      .frameElement()
      .then((el) => el.boundingBox())
      .catch(() => null);
    const chapter2InitialX =
      settledChapter2Box && settledChapter2Box.width > 0 && settledChapter2Box.height > 0
        ? settledChapter2Box.x
        : chapter2Ready.x;
    let horizontalShift = null;
    for (let attempt = 0; attempt < 3 && horizontalShift === null; attempt += 1) {
      await ctx.page.locator('#reader-viewport').focus();
      await ctx.page.keyboard.press('PageDown');
      horizontalShift = await pollUntil(async () => {
        const box = await firstPageTurn.frame
          .frameElement()
          .then((el) => el.boundingBox())
          .catch(() => null);
        if (!box || box.width <= 0 || box.height <= 0) return null;
        return box.x < chapter2InitialX - 20 ? chapter2InitialX - box.x : null;
      }, 1000);
    }
    if (horizontalShift === null) {
      return {
        pass: false,
        detail: `Paginated chapter did not shift horizontally on PageDown (initialX=${chapter2InitialX.toFixed(1)})`,
      };
    }
    paginationNote = `PageDown advanced to next chapter and shifted horizontally by ${horizontalShift.toFixed(1)}px`;
  }

  return {
    pass: true,
    detail: `Honored package rendition:flow=paginated (flow="paginated", select="paginated", column-width=${columnized}, ${paginationNote})`,
  };
}

async function checkPkgFlowScrolledDoc(ctx) {
  const settled = await waitForReaderSettled(ctx.page);
  if (!settled || settled.kind !== 'frame') {
    return {
      pass: false,
      detail: settled?.kind === 'error' ? `Unexpected error: ${settled.errorText}` : 'Reader did not settle',
    };
  }

  const hostState = await ctx.page.evaluate(() => {
    const paginator = document.querySelector('foliate-paginator');
    const roll = document.querySelector('foliate-roll');
    const paginatedItem = document.querySelector('#layout-paginated');
    const scrolledItem = document.querySelector('#layout-scrolled');
    const layoutSelectValue =
      paginatedItem?.getAttribute('aria-checked') === 'true'
        ? 'paginated'
        : scrolledItem?.getAttribute('aria-checked') === 'true'
          ? 'scrolled'
          : null;
    return {
      hasPaginator: Boolean(paginator),
      flow: paginator?.getAttribute('flow') ?? null,
      hasRoll: Boolean(roll),
      layoutSelectValue,
    };
  });

  if (!hostState.hasPaginator || hostState.hasRoll) {
    return {
      pass: false,
      detail: `Expected single-section <foliate-paginator> for scrolled-doc (paginator=${hostState.hasPaginator}, roll=${hostState.hasRoll})`,
    };
  }
  if (hostState.flow !== 'scrolled' || hostState.layoutSelectValue !== 'scrolled') {
    return {
      pass: false,
      detail: `Expected scrolled flow on open (flow="${hostState.flow}", select="${hostState.layoutSelectValue}")`,
    };
  }

  const blobFrames = ctx.page.frames().filter((f) => f.url().startsWith('blob:'));
  if (blobFrames.length !== 1) {
    return {
      pass: false,
      detail: `Expected 1 mounted chapter frame in scrolled-doc mode, found ${blobFrames.length}`,
    };
  }

  const colWidth = await settled.frame
    .evaluate(() => getComputedStyle(document.documentElement).columnWidth)
    .catch(() => null);
  if (colWidth && colWidth !== 'auto') {
    return {
      pass: false,
      detail: `Expected non-columnized document in scrolled-doc mode, got column-width=${colWidth}`,
    };
  }

  const initialUrl = settled.frame.url();
  const initialText = await settled.frame
    .evaluate(() => (document.body?.textContent ?? '').replace(/\s+/g, ' ').trim())
    .catch(() => '');

  await ctx.page.locator('#next-section').click();
  const nextSection = await pollUntil(async () => {
    const frames = ctx.page.frames().filter((f) => f.url().startsWith('blob:'));
    if (frames.length !== 1) return null;
    const frame = frames[0];
    const box = await frame
      .frameElement()
      .then((el) => el.boundingBox())
      .catch(() => null);
    if (!box || box.width <= 0 || box.height <= 0) return null;
    const text = await frame
      .evaluate(() => (document.body?.textContent ?? '').replace(/\s+/g, ' ').trim())
      .catch(() => '');
    if (frame.url() !== initialUrl || (text && text !== initialText)) {
      return { frame, box };
    }
    return null;
  }, 4000);

  if (!nextSection) {
    return {
      pass: false,
      detail: 'Clicking #next-section did not navigate to the next single-section document in scrolled-doc mode',
    };
  }

  const initialTopY = nextSection.box.y;
  await ctx.page.locator('#reader-viewport').focus();
  await ctx.page.keyboard.press('PageDown');

  const scrolledDelta = await pollUntil(async () => {
    const box = await nextSection.frame
      .frameElement()
      .then((el) => el.boundingBox())
      .catch(() => null);
    if (!box || box.width <= 0 || box.height <= 0) return null;
    return box.y < initialTopY - 20 ? initialTopY - box.y : null;
  }, 3000);

  if (scrolledDelta === null) {
    return {
      pass: false,
      detail: `Scrolled-doc mode did not scroll vertically > 20px on PageDown (initialY=${initialTopY.toFixed(1)})`,
    };
  }

  return {
    pass: true,
    detail: `Honored package rendition:flow=scrolled-doc with single-section <foliate-paginator flow="scrolled">, #next-section navigation, and PageDown vertical scroll (delta=${scrolledDelta.toFixed(1)}px)`,
  };
}

async function checkPkgFlowScrolledContinuous(ctx) {
  const settled = await waitForReaderSettled(ctx.page);
  if (!settled || settled.kind !== 'frame') {
    return {
      pass: false,
      detail: settled?.kind === 'error' ? `Unexpected error: ${settled.errorText}` : 'Reader did not settle',
    };
  }

  const hostState = await ctx.page.evaluate(() => {
    const roll = document.querySelector('foliate-roll');
    const paginator = document.querySelector('foliate-paginator');
    const paginatedItem = document.querySelector('#layout-paginated');
    const scrolledItem = document.querySelector('#layout-scrolled');
    const layoutSelectValue =
      paginatedItem?.getAttribute('aria-checked') === 'true'
        ? 'paginated'
        : scrolledItem?.getAttribute('aria-checked') === 'true'
          ? 'scrolled'
          : null;
    return {
      hasRoll: Boolean(roll),
      mode: roll?.getAttribute('mode') ?? null,
      hasPaginator: Boolean(paginator),
      layoutSelectValue,
    };
  });

  if (!hostState.hasRoll || hostState.hasPaginator || hostState.mode !== 'continuous') {
    return {
      pass: false,
      detail: `Expected <foliate-roll mode="continuous"> (roll=${hostState.hasRoll}, mode="${hostState.mode}", paginator=${hostState.hasPaginator})`,
    };
  }

  const frames = await pollUntil(async () => {
    const list = await getStackedRollFrames(ctx.page);
    return list.length >= 2 ? list : null;
  }, 5000);

  if (!frames) {
    const current = await getStackedRollFrames(ctx.page);
    return {
      pass: false,
      detail: `Expected >=2 stacked spine frames in scrolled-continuous mode, found ${current.length}`,
    };
  }

  const verticalOrderOk = frames[1].box.y >= frames[0].box.y + frames[0].box.height - 2;
  if (!verticalOrderOk) {
    return {
      pass: false,
      detail: `Section 2 did not stack below section 1 (y0=${frames[0].box.y.toFixed(1)}, h0=${frames[0].box.height.toFixed(1)}, y1=${frames[1].box.y.toFixed(1)})`,
    };
  }

  const initialTopY = frames[0].box.y;
  await ctx.page.locator('#reader-viewport').focus();
  await ctx.page.keyboard.press('PageDown');

  const scrolled = await pollUntil(async () => {
    const after = await getStackedRollFrames(ctx.page);
    if (after.length === 0) return null;
    return after[0].box.y < initialTopY - 20 ? after[0].box.y : null;
  }, 3000);

  if (scrolled === null) {
    return {
      pass: false,
      detail: `Continuous scroll did not move content vertically on PageDown (initialY=${initialTopY.toFixed(1)})`,
    };
  }

  return {
    pass: true,
    detail: `Honored scrolled-continuous with ${frames.length} stacked frames in <foliate-roll mode="continuous"> (scrolled delta=${(initialTopY - scrolled).toFixed(1)}px)`,
  };
}

async function checkReflowAlignXCenter(ctx) {
  const settled = await waitForReaderSettled(ctx.page);
  if (!settled || settled.kind !== 'frame') {
    return {
      pass: false,
      detail: settled?.kind === 'error' ? `Unexpected error: ${settled.errorText}` : 'Reader did not settle',
    };
  }

  // Navigate to section 2 (content_002.xhtml) which declares properties="rendition:align-x-center"
  await ctx.page.locator('#next-section').click();
  const centeredFrame = await waitForChapterFrameWithText(
    ctx.page,
    'The test passes if this page appears centered in the viewport.',
    6000,
  );
  if (!centeredFrame) {
    return {
      pass: false,
      detail: 'Could not navigate to content_002.xhtml (rendition:align-x-center section)',
    };
  }

  const geometry = await pollUntil(async () => {
    const viewportBox = await ctx.page.locator('#reader-viewport').boundingBox();
    if (!viewportBox || viewportBox.width <= 0) return null;
    const frameEl = await centeredFrame.frameElement();
    const frameBox = await frameEl.boundingBox();
    if (!frameBox || frameBox.width <= 0) return null;
    const bodyRect = await centeredFrame
      .evaluate(() => {
        const r = document.body.getBoundingClientRect();
        return { left: r.left, right: r.right, width: r.width, height: r.height };
      })
      .catch(() => null);
    if (!bodyRect || bodyRect.width <= 0) return null;
    const absLeft = frameBox.x + bodyRect.left;
    const absRight = frameBox.x + bodyRect.right;
    const leftGap = absLeft - viewportBox.x;
    const rightGap = viewportBox.x + viewportBox.width - absRight;
    const diff = Math.abs(leftGap - rightGap);
    if (bodyRect.width < viewportBox.width - 40 && diff <= 16) {
      return {
        viewportWidth: viewportBox.width,
        bodyWidth: bodyRect.width,
        leftGap,
        rightGap,
        diff,
      };
    }
    return null;
  }, 4000);

  if (!geometry) {
    const viewportBox = await ctx.page.locator('#reader-viewport').boundingBox();
    const frameEl = await centeredFrame.frameElement().catch(() => null);
    const frameBox = frameEl ? await frameEl.boundingBox().catch(() => null) : null;
    const bodyRect = await centeredFrame
      .evaluate(() => {
        const r = document.body.getBoundingClientRect();
        return { left: r.left, right: r.right, width: r.width };
      })
      .catch(() => null);
    return {
      pass: false,
      detail: `align-x-center section was not horizontally centered (viewportW=${viewportBox?.width.toFixed(1)}, frameX=${frameBox?.x.toFixed(1)}, body=${JSON.stringify(bodyRect)})`,
    };
  }

  return {
    pass: true,
    detail: `Horizontally centered align-x-center section (bodyW=${geometry.bodyWidth.toFixed(1)}px in viewportW=${geometry.viewportWidth.toFixed(1)}px, leftGap=${geometry.leftGap.toFixed(1)}px, rightGap=${geometry.rightGap.toFixed(1)}px, diff=${geometry.diff.toFixed(1)}px)`,
  };
}

async function inspectRollFrameContent(page, frameInfo, kind, label) {
  if (kind === 'svg') {
    const svgInfo = await pollUntil(async () => {
      const res = await frameInfo.frame
        .evaluate(() => {
          const img = document.querySelector('svg image');
          if (!img) return null;
          const href =
            img.getAttribute('href') ||
            img.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ||
            img.getAttribute('xlink:href') ||
            '';
          const r = img.getBoundingClientRect();
          return { href, width: r.width, height: r.height };
        })
        .catch(() => null);
      return res && res.href.startsWith('blob:') && res.width > 0 && res.height > 0 ? res : null;
    }, 4000);
    if (!svgInfo) {
      return { ok: false, detail: `${label} SVG <image> did not resolve with blob: URL and non-zero size` };
    }
    return { ok: true, detail: `${label} SVG (${svgInfo.width.toFixed(0)}x${svgInfo.height.toFixed(0)})` };
  }

  const imgInfo = await pollUntil(async () => {
    const res = await frameInfo.frame
      .evaluate(() => {
        const csp =
          document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '';
        const img = document.querySelector('img');
        const text = (document.body?.textContent ?? '').trim();
        if (!img) return null;
        const r = img.getBoundingClientRect();
        return {
          csp,
          root: document.documentElement?.localName ?? '',
          text,
          src: img.getAttribute('src') ?? '',
          complete: img.complete,
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
          width: r.width,
          height: r.height,
        };
      })
      .catch(() => null);
    if (!res || !res.complete || res.naturalWidth <= 0 || res.naturalHeight <= 0 || res.width <= 0 || res.height <= 0) {
      return null;
    }
    return res;
  }, 4000);

  if (!imgInfo) {
    return { ok: false, detail: `${label} <img> did not load with non-zero dimensions` };
  }
  if (kind === 'spine') {
    if (imgInfo.root !== 'html') {
      return { ok: false, detail: `${label} was not wrapped in XHTML (root=${imgInfo.root})` };
    }
    if (
      !imgInfo.csp.includes("default-src 'none'") ||
      !imgInfo.csp.includes("script-src 'none'") ||
      !imgInfo.csp.includes('img-src blob: data:')
    ) {
      return { ok: false, detail: `${label} missing STRICT_EPUB_CSP (got "${imgInfo.csp}")` };
    }
    if (!imgInfo.src.startsWith('blob:')) {
      return { ok: false, detail: `${label} <img> src was not a blob: URL` };
    }
    if (imgInfo.text.length > 0) {
      return { ok: false, detail: `${label} rendered fallback text ("${imgInfo.text.slice(0, 40)}")` };
    }
  }
  return { ok: true, detail: `${label} (${imgInfo.naturalWidth}x${imgInfo.naturalHeight})` };
}

async function checkRollLayout(ctx, { mode }) {
  const settled = await waitForReaderSettled(ctx.page);
  if (!settled || settled.kind !== 'frame') {
    return {
      pass: false,
      detail: settled?.kind === 'error' ? `Unexpected error: ${settled.errorText}` : 'Reader did not settle',
    };
  }

  const hostState = await ctx.page.evaluate(() => {
    const roll = document.querySelector('foliate-roll');
    const scrolledItem = document.querySelector('#layout-scrolled');
    const paginatedItem = document.querySelector('#layout-paginated');
    const zoomGroup = document.querySelector('#fxl-zoom-group');
    return {
      hasRoll: Boolean(roll),
      rollMode: roll?.getAttribute('mode') ?? null,
      layoutDisabled: Boolean(
        scrolledItem?.getAttribute('aria-disabled') === 'true' &&
        paginatedItem?.getAttribute('aria-disabled') === 'true',
      ),
      zoomHidden: !zoomGroup || zoomGroup.hasAttribute('hidden'),
    };
  });

  if (!hostState.hasRoll || hostState.rollMode !== 'roll') {
    return {
      pass: false,
      detail: `Expected <foliate-roll mode="roll"> (hasRoll=${hostState.hasRoll}, mode="${hostState.rollMode}")`,
    };
  }
  if (!hostState.layoutDisabled) {
    return { pass: false, detail: 'Expected layout selector to be disabled for roll publication' };
  }
  if (!hostState.zoomHidden) {
    return { pass: false, detail: 'Expected fixed-layout zoom controls to remain hidden for roll publication' };
  }

  const frames = await pollUntil(async () => {
    const list = await getStackedRollFrames(ctx.page);
    return list.length >= 2 ? list : null;
  }, 6000);

  if (!frames) {
    const current = await getStackedRollFrames(ctx.page);
    return {
      pass: false,
      detail: `Expected >=2 vertically stacked frames in roll mode, found ${current.length}`,
    };
  }

  // Verify zero vertical gap between consecutive stacked frames
  const gap = Math.abs(frames[1].box.y - (frames[0].box.y + frames[0].box.height));
  if (gap > 2) {
    return {
      pass: false,
      detail: `Expected zero gap between stacked roll frames, measured ${gap.toFixed(1)}px`,
    };
  }

  const frame0Kind = mode === 'spine' ? 'spine' : 'xhtml';
  const frame1Kind = mode === 'svg' ? 'svg' : mode === 'spine' ? 'spine' : 'xhtml';
  const check0 = await inspectRollFrameContent(ctx.page, frames[0], frame0Kind, 'Roll frame 0');
  if (!check0.ok) return { pass: false, detail: check0.detail };
  const check1 = await inspectRollFrameContent(ctx.page, frames[1], frame1Kind, 'Roll frame 1');
  if (!check1.ok) return { pass: false, detail: check1.detail };

  // Verify visible top frame has actual painted pixels (not blank)
  const viewportBox = await ctx.page.locator('#reader-viewport').boundingBox();
  if (viewportBox && viewportBox.width > 0 && viewportBox.height > 0) {
    const clipTop = Math.max(viewportBox.y, frames[0].box.y);
    const clipBottom = Math.min(viewportBox.y + viewportBox.height, frames[0].box.y + frames[0].box.height);
    if (clipBottom - clipTop > 20) {
      const png = await screenshotBox(ctx.page, {
        x: Math.max(viewportBox.x, frames[0].box.x),
        y: clipTop,
        width: Math.min(viewportBox.width, frames[0].box.width),
        height: clipBottom - clipTop,
      });
      const painted = countMatchingPixels(png, isNonWhitePixel);
      if (painted.matches < 500) {
        return {
          pass: false,
          detail: `Roll frame 0 rendered blank/unpainted (${painted.matches} non-white pixels)`,
        };
      }
    }
  }

  // Verify continuous scrolling moves frames smoothly and loads later sections
  const initialTopY = frames[0].box.y;
  await ctx.page.locator('#reader-viewport').focus();
  await ctx.page.keyboard.press('PageDown');

  const movedY = await pollUntil(async () => {
    const after = await getStackedRollFrames(ctx.page);
    if (after.length === 0) return null;
    return after[0].box.y < initialTopY - 20 ? after[0].box.y : null;
  }, 3000);

  if (movedY === null) {
    return {
      pass: false,
      detail: `Roll container did not scroll continuously on PageDown (initialY=${initialTopY.toFixed(1)})`,
    };
  }

  // For mixed spine (Title, A, B are XHTML; C, D are direct spine PNGs), jump to section 3 (C) and verify CSP wrapper
  if (mode === 'mixed') {
    await ctx.page.locator('#next-section').click();
    await ctx.page.locator('#next-section').click();
    await ctx.page.locator('#next-section').click();
    const spineFrame = await pollUntil(async () => {
      const list = await getStackedRollFrames(ctx.page);
      for (const item of list) {
        const isWrappedSpine = await item.frame
          .evaluate(() => {
            const img = document.querySelector('img');
            const fig = document.querySelector('figure');
            const csp =
              document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '';
            return Boolean(img && !fig && img.complete && img.naturalWidth > 0 && csp.includes("default-src 'none'"));
          })
          .catch(() => false);
        if (isWrappedSpine) return item;
      }
      return null;
    }, 5000);
    if (!spineFrame) {
      return {
        pass: false,
        detail: 'Mixed roll publication did not render CSP-wrapped direct spine PNG (C/D)',
      };
    }
    const spineCheck = await inspectRollFrameContent(ctx.page, spineFrame, 'spine', 'Mixed spine PNG');
    if (!spineCheck.ok) return { pass: false, detail: spineCheck.detail };
  }

  return {
    pass: true,
    detail: `Rendered <foliate-roll mode="roll"> (${mode}) with zero-gap stacking (gap=${gap.toFixed(1)}px), ${check0.detail}, ${check1.detail}`,
  };
}

async function waitForActiveEngine(page, expectedTag, timeoutMs = 6000) {
  const otherTag = expectedTag === 'foliate-fxl' ? 'foliate-paginator' : 'foliate-fxl';
  return pollUntil(async () => {
    const host = await page.evaluate(
      ({ expected, other }) => {
        const el = document.querySelector(expected);
        const otherEl = document.querySelector(other);
        if (!el || otherEl) return null;
        return {
          tag: expected,
          flow: el.getAttribute('flow'),
        };
      },
      { expected: expectedTag, other: otherTag },
    );
    if (!host) return null;

    const frames = [];
    for (const frame of page.frames()) {
      if (!frame.url().startsWith('blob:')) continue;
      try {
        const frameEl = await frame.frameElement();
        const box = await frameEl.boundingBox();
        if (!box || box.width <= 0 || box.height <= 0) continue;
        const info = await frame.evaluate(() => {
          const img = document.querySelector('img');
          return {
            ready: document.readyState === 'complete',
            text: (document.documentElement?.textContent ?? '').replace(/\s+/g, ' ').trim(),
            hasLoadedImg: Boolean(img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0),
          };
        });
        if (!info.ready) continue;
        frames.push({ frame, box, text: info.text, hasLoadedImg: info.hasLoadedImg });
      } catch {
        // Frame may still be navigating or detached.
      }
    }
    if (frames.length === 0) return null;
    frames.sort((a, b) => a.box.x - b.box.x);
    return { ...host, frames };
  }, timeoutMs);
}

async function checkSpineOverridePrePagToReflow(
  ctx,
  { expectImageOnPage1 = false, expectCsp = false } = {},
) {
  await ctx.page.setViewportSize({ width: 1280, height: 800 });
  try {
    const settled = await waitForReaderSettled(ctx.page);
    if (!settled || settled.kind !== 'frame') {
      return {
        pass: false,
        detail: settled?.kind === 'error' ? `Unexpected error: ${settled.errorText}` : 'Reader did not settle',
      };
    }

    const page1 = await waitForActiveEngine(ctx.page, 'foliate-fxl');
    if (!page1) {
      return { pass: false, detail: 'Expected page 1 to mount <foliate-fxl>' };
    }
    const page1Frame = page1.frames[0];
    const page1Meta = await page1Frame.frame
      .evaluate(() => {
        const cspMeta = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
        const img = document.querySelector('img');
        return {
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          csp: cspMeta?.getAttribute('content') ?? '',
          imgSrc: img?.getAttribute('src') ?? '',
        };
      })
      .catch(() => null);
    if (!page1Meta || page1Meta.innerWidth !== 1000 || page1Meta.innerHeight !== 600) {
      return {
        pass: false,
        detail: `Expected page 1 FXL ICB 1000x600, got ${page1Meta ? `${page1Meta.innerWidth}x${page1Meta.innerHeight}` : 'null'}`,
      };
    }
    if (expectImageOnPage1) {
      if (!page1.frames.some((f) => f.hasLoadedImg)) {
        return { pass: false, detail: 'Expected page 1 fixed-layout frame to render a loaded <img>' };
      }
      const png = await screenshotBox(ctx.page, page1Frame.box);
      const painted = countMatchingPixels(png, isNonWhitePixel);
      if (painted.matches < 500) {
        return {
          pass: false,
          detail: `Expected page 1 fixed-layout image to paint >= 500 non-white pixels, got ${painted.matches}`,
        };
      }
    }
    if (expectCsp) {
      if (
        !page1Meta.csp.includes("default-src 'none'") ||
        !page1Meta.csp.includes("script-src 'none'") ||
        !page1Meta.csp.includes('img-src blob: data:') ||
        !page1Meta.csp.includes('style-src blob:')
      ) {
        return {
          pass: false,
          detail: `Expected page 1 wrapped spine image to include STRICT_EPUB_CSP meta tag (got "${page1Meta.csp}")`,
        };
      }
    }

    const layoutEnabled = await ctx.page.evaluate(() => {
      const scrolledItem = document.querySelector('#layout-scrolled');
      const paginatedItem = document.querySelector('#layout-paginated');
      return Boolean(
        scrolledItem &&
        paginatedItem &&
        scrolledItem.getAttribute('aria-disabled') !== 'true' &&
        paginatedItem.getAttribute('aria-disabled') !== 'true',
      );
    });
    if (!layoutEnabled) {
      return { pass: false, detail: 'Expected layout selector to remain enabled for mixed-layout book' };
    }

    await ctx.page.locator('#next-section').click();
    const page2 = await waitForActiveEngine(ctx.page, 'foliate-paginator');
    if (!page2) {
      return { pass: false, detail: 'Expected page 2 override to switch to <foliate-paginator>' };
    }
    const page2Text = page2.frames.map((f) => f.text).join(' ');
    if (!page2Text.includes('Lorem ipsum') && !page2Text.includes('Reflowable')) {
      return { pass: false, detail: `Unexpected page 2 reflowable text: "${page2Text.slice(0, 120)}"` };
    }

    const page2Frame = page2.frames[0].frame;
    const wideHeight = await page2Frame
      .evaluate(() => document.body.getBoundingClientRect().height)
      .catch(() => 0);
    await ctx.page.setViewportSize({ width: 600, height: 1000 });
    const reflowedHeight = await pollUntil(async () => {
      const h = await page2Frame
        .evaluate(() => document.body.getBoundingClientRect().height)
        .catch(() => 0);
      return h > wideHeight + 20 ? h : null;
    }, 4000);
    if (!reflowedHeight) {
      const actualNarrow = await page2Frame
        .evaluate(() => document.body.getBoundingClientRect().height)
        .catch(() => 0);
      return {
        pass: false,
        detail: `Page 2 did not reflow on viewport resize 1280x800 -> 600x1000 (wideHeight=${Math.round(wideHeight)}, narrowHeight=${Math.round(actualNarrow)})`,
      };
    }

    return {
      pass: true,
      detail: `Switched cleanly from <foliate-fxl> 1000x600 (page 1) to reflowable <foliate-paginator> (page 2, reflowed ${Math.round(wideHeight)}px -> ${Math.round(reflowedHeight)}px)`,
    };
  } finally {
    await ctx.page.setViewportSize({ width: 1280, height: 800 });
  }
}

async function checkSpineOverrideReflowToPrePag(
  ctx,
  { expectImageOnPage2 = false, expectCsp = false } = {},
) {
  await ctx.page.setViewportSize({ width: 1280, height: 800 });
  try {
    const settled = await waitForReaderSettled(ctx.page);
    if (!settled || settled.kind !== 'frame') {
      return {
        pass: false,
        detail: settled?.kind === 'error' ? `Unexpected error: ${settled.errorText}` : 'Reader did not settle',
      };
    }

    const page1 = await waitForActiveEngine(ctx.page, 'foliate-paginator');
    if (!page1) {
      return { pass: false, detail: 'Expected page 1 to mount <foliate-paginator>' };
    }

    await ctx.page.locator('#next-section').click();
    const page2 = await waitForActiveEngine(ctx.page, 'foliate-fxl');
    if (!page2) {
      return { pass: false, detail: 'Expected page 2 override to switch to <foliate-fxl>' };
    }
    if (page2.frames.length !== 1) {
      return {
        pass: false,
        detail: `Expected single centered page for rendition:spread-none on page 2, found ${page2.frames.length} frames`,
      };
    }
    const page2Frame = page2.frames[0];
    const page2Meta = await page2Frame.frame
      .evaluate(() => {
        const cspMeta = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
        const img = document.querySelector('img');
        return {
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          csp: cspMeta?.getAttribute('content') ?? '',
          imgSrc: img?.getAttribute('src') ?? '',
        };
      })
      .catch(() => null);
    if (!page2Meta || page2Meta.innerWidth !== 1000 || page2Meta.innerHeight !== 600) {
      return {
        pass: false,
        detail: `Expected page 2 FXL ICB 1000x600, got ${page2Meta ? `${page2Meta.innerWidth}x${page2Meta.innerHeight}` : 'null'}`,
      };
    }
    if (expectImageOnPage2) {
      if (!page2Frame.hasLoadedImg) {
        return { pass: false, detail: 'Expected page 2 fixed-layout frame to render a loaded <img>' };
      }
      const png = await screenshotBox(ctx.page, page2Frame.box);
      const painted = countMatchingPixels(png, isNonWhitePixel);
      if (painted.matches < 500) {
        return {
          pass: false,
          detail: `Expected page 2 fixed-layout image to paint >= 500 non-white pixels, got ${painted.matches}`,
        };
      }
    }
    if (expectCsp) {
      if (
        !page2Meta.csp.includes("default-src 'none'") ||
        !page2Meta.csp.includes("script-src 'none'") ||
        !page2Meta.csp.includes('img-src blob: data:') ||
        !page2Meta.csp.includes('style-src blob:')
      ) {
        return {
          pass: false,
          detail: `Expected page 2 wrapped spine image to include STRICT_EPUB_CSP meta tag (got "${page2Meta.csp}")`,
        };
      }
    }

    const viewportBox = await ctx.page.locator('#reader-viewport').boundingBox();
    if (!viewportBox || viewportBox.width <= 0 || viewportBox.height <= 0) {
      return { pass: false, detail: 'Could not measure #reader-viewport bounding box on page 2' };
    }
    const vpCenter = viewportBox.x + viewportBox.width / 2;
    const frameCenter = page2Frame.box.x + page2Frame.box.width / 2;
    if (Math.abs(frameCenter - vpCenter) > 40) {
      return {
        pass: false,
        detail: `Expected page 2 spread-none frame centered near ${Math.round(vpCenter)}px, got ${Math.round(frameCenter)}px`,
      };
    }

    await ctx.page.locator('#next-section').click();
    const page3 = await waitForActiveEngine(ctx.page, 'foliate-paginator');
    if (!page3) {
      return { pass: false, detail: 'Expected page 3 to switch back to <foliate-paginator>' };
    }
    const page3Text = page3.frames.map((f) => f.text).join(' ');
    if (!page3Text.includes('Lorem ipsum') && !page3Text.includes('Third Section')) {
      return { pass: false, detail: `Unexpected page 3 reflowable text: "${page3Text.slice(0, 120)}"` };
    }

    const page3Frame = page3.frames[0].frame;
    const wideHeight = await page3Frame
      .evaluate(() => document.body.getBoundingClientRect().height)
      .catch(() => 0);
    await ctx.page.setViewportSize({ width: 600, height: 1000 });
    const reflowedHeight = await pollUntil(async () => {
      const h = await page3Frame
        .evaluate(() => document.body.getBoundingClientRect().height)
        .catch(() => 0);
      return h > wideHeight + 20 ? h : null;
    }, 4000);
    if (!reflowedHeight) {
      const actualNarrow = await page3Frame
        .evaluate(() => document.body.getBoundingClientRect().height)
        .catch(() => 0);
      return {
        pass: false,
        detail: `Page 3 did not reflow on viewport resize 1280x800 -> 600x1000 (wideHeight=${Math.round(wideHeight)}, narrowHeight=${Math.round(actualNarrow)})`,
      };
    }

    return {
      pass: true,
      detail: `Switched cleanly <foliate-paginator> (page 1) -> centered <foliate-fxl> 1000x600 (page 2) -> reflowable <foliate-paginator> (page 3, reflowed ${Math.round(wideHeight)}px -> ${Math.round(reflowedHeight)}px)`,
    };
  } finally {
    await ctx.page.setViewportSize({ width: 1280, height: 800 });
  }
}

async function advanceToEngine(page, expectedTag, maxClicks = 8) {
  for (let i = 0; i < maxClicks; i += 1) {
    await page.locator('#next-section').click();
    const active = await waitForActiveEngine(page, expectedTag, 1500);
    if (active) {
      return active;
    }
  }
  return waitForActiveEngine(page, expectedTag, 4000);
}

async function checkLayPageLayoutBoth(ctx) {
  await ctx.page.setViewportSize({ width: 1280, height: 800 });
  try {
    const settled = await waitForReaderSettled(ctx.page);
    if (!settled || settled.kind !== 'frame') {
      return {
        pass: false,
        detail: settled?.kind === 'error' ? `Unexpected error: ${settled.errorText}` : 'Reader did not settle',
      };
    }

    const page1 = await waitForActiveEngine(ctx.page, 'foliate-fxl');
    const p1Frame = page1?.frames.find((f) => f.text.includes('Page 1.'));
    if (!page1 || !p1Frame) {
      return { pass: false, detail: 'Expected Page 1 in <foliate-fxl>' };
    }
    const p1Icb = await p1Frame.frame
      .evaluate(() => ({ innerWidth: window.innerWidth, innerHeight: window.innerHeight }))
      .catch(() => null);
    if (!p1Icb || p1Icb.innerWidth !== 900 || p1Icb.innerHeight !== 600) {
      return {
        pass: false,
        detail: `Expected Page 1 FXL ICB 900x600, got ${p1Icb ? `${p1Icb.innerWidth}x${p1Icb.innerHeight}` : 'null'}`,
      };
    }

    await ctx.page.locator('#next-section').click();
    const page2 = await waitForActiveEngine(ctx.page, 'foliate-paginator');
    if (!page2 || !page2.frames.some((f) => f.text.includes('Page 2.'))) {
      return { pass: false, detail: 'Expected Page 2 to advance onto the next page in <foliate-paginator>' };
    }

    const page2Frame = page2.frames[0].frame;
    const wideHeight = await page2Frame
      .evaluate(() => document.body.getBoundingClientRect().height)
      .catch(() => 0);
    await ctx.page.setViewportSize({ width: 600, height: 1000 });
    const reflowedHeight = await pollUntil(async () => {
      const h = await page2Frame
        .evaluate(() => document.body.getBoundingClientRect().height)
        .catch(() => 0);
      return h > wideHeight + 20 ? h : null;
    }, 4000);
    if (!reflowedHeight) {
      const actualNarrow = await page2Frame
        .evaluate(() => document.body.getBoundingClientRect().height)
        .catch(() => 0);
      return {
        pass: false,
        detail: `Page 2 did not reflow on viewport resize 1280x800 -> 600x1000 (wideHeight=${Math.round(wideHeight)}, narrowHeight=${Math.round(actualNarrow)})`,
      };
    }
    await ctx.page.setViewportSize({ width: 1280, height: 800 });

    const page3 = await advanceToEngine(ctx.page, 'foliate-fxl');
    const p3Frame = page3?.frames.find((f) => f.text.includes('Page 3.'));
    if (!page3 || !p3Frame) {
      return { pass: false, detail: 'Expected Page 3 to switch back to <foliate-fxl>' };
    }
    const p3Icb = await p3Frame.frame
      .evaluate(() => ({ innerWidth: window.innerWidth, innerHeight: window.innerHeight }))
      .catch(() => null);
    if (!p3Icb || p3Icb.innerWidth !== 900 || p3Icb.innerHeight !== 600) {
      return {
        pass: false,
        detail: `Expected Page 3 FXL ICB 900x600, got ${p3Icb ? `${p3Icb.innerWidth}x${p3Icb.innerHeight}` : 'null'}`,
      };
    }

    return {
      pass: true,
      detail: `Page 1 (<foliate-fxl> 900x600) -> Page 2 (<foliate-paginator>, reflowed ${Math.round(wideHeight)}px -> ${Math.round(reflowedHeight)}px) -> Page 3 (<foliate-fxl> 900x600)`,
    };
  } finally {
    await ctx.page.setViewportSize({ width: 1280, height: 800 });
  }
}

async function checkLayPageLayoutBothSpread(ctx) {
  await ctx.page.setViewportSize({ width: 1280, height: 800 });
  const settled = await waitForReaderSettled(ctx.page);
  if (!settled || settled.kind !== 'frame') {
    return {
      pass: false,
      detail: settled?.kind === 'error' ? `Unexpected error: ${settled.errorText}` : 'Reader did not settle',
    };
  }

  const page1 = await waitForActiveEngine(ctx.page, 'foliate-fxl');
  const p1Frame = page1?.frames.find((f) => f.text.includes('Page 1.'));
  if (!page1 || !p1Frame) {
    return { pass: false, detail: 'Expected Page 1 in <foliate-fxl>' };
  }
  const p1Icb = await p1Frame.frame
    .evaluate(() => ({ innerWidth: window.innerWidth, innerHeight: window.innerHeight }))
    .catch(() => null);
  if (!p1Icb || p1Icb.innerWidth !== 900 || p1Icb.innerHeight !== 600) {
    return {
      pass: false,
      detail: `Expected Page 1 FXL ICB 900x600, got ${p1Icb ? `${p1Icb.innerWidth}x${p1Icb.innerHeight}` : 'null'}`,
    };
  }

  await ctx.page.locator('#next-section').click();
  const page2 = await waitForActiveEngine(ctx.page, 'foliate-paginator');
  if (!page2 || !page2.frames.some((f) => f.text.includes('Page 2.'))) {
    return { pass: false, detail: 'Expected Page 2 in <foliate-paginator>' };
  }
  if (page2.flow !== 'paginated') {
    return { pass: false, detail: `Expected Page 2 in paginated spread mode, got flow="${page2.flow}"` };
  }

  const viewportBox = await ctx.page.locator('#reader-viewport').boundingBox();
  if (!viewportBox || viewportBox.width <= 0 || viewportBox.height <= 0) {
    return { pass: false, detail: 'Could not measure #reader-viewport bounding box on Page 2' };
  }
  const page2ParagraphBox = await page2.frames[0].frame.locator('p').first().boundingBox();
  if (!page2ParagraphBox || page2ParagraphBox.width <= 0 || page2ParagraphBox.height <= 0) {
    return { pass: false, detail: 'Could not measure Page 2 first paragraph bounding box' };
  }
  const vpCenter = viewportBox.x + viewportBox.width / 2;
  const page2LeftCenter = page2ParagraphBox.x + page2ParagraphBox.width / 2;
  if (page2LeftCenter > vpCenter + 20) {
    return {
      pass: false,
      detail: `Expected Page 2 (page-spread-left) on left side of synthetic spread, got center x=${Math.round(page2LeftCenter)} vs viewport center ${Math.round(vpCenter)}`,
    };
  }

  // Explicitly verify LTR 2-column page-spread-right placement (leading blank column pushes content to right half)
  let rightPlacementOk = false;
  let rightCenterX = null;
  try {
    const toggledRight = await ctx.page.evaluate(() => {
      const paginator = document.querySelector('foliate-paginator');
      const sec = paginator?.sections?.[1];
      if (!paginator || !sec || typeof paginator.render !== 'function') return false;
      sec.pageSpread = 'right';
      paginator.render();
      return true;
    });
    if (!toggledRight) {
      return {
        pass: false,
        detail: 'Could not exercise page-spread-right placement on <foliate-paginator>',
      };
    }
    const rightBox = await pollUntil(async () => {
      const box = await page2.frames[0].frame.locator('p').first().boundingBox();
      if (!box || box.width <= 0 || box.height <= 0) return null;
      const center = box.x + box.width / 2;
      rightCenterX = center;
      return center > vpCenter ? box : null;
    }, 3000);
    rightPlacementOk = Boolean(rightBox);
  } finally {
    await ctx.page
      .evaluate(() => {
        const paginator = document.querySelector('foliate-paginator');
        const sec = paginator?.sections?.[1];
        if (paginator && sec && typeof paginator.render === 'function') {
          sec.pageSpread = 'left';
          paginator.render();
        }
      })
      .catch(() => undefined);
  }
  if (!rightPlacementOk) {
    return {
      pass: false,
      detail: `Expected page-spread-right to place LTR 2-column content on right half of spread (> ${Math.round(vpCenter)}px), got center x=${rightCenterX !== null ? Math.round(rightCenterX) : 'null'}`,
    };
  }

  const page3 = await advanceToEngine(ctx.page, 'foliate-fxl');
  const p3Frame = page3?.frames.find((f) => f.text.includes('Page 3.'));
  if (!page3 || !p3Frame) {
    return { pass: false, detail: 'Expected Page 3 in <foliate-fxl>' };
  }
  const p3Icb = await p3Frame.frame
    .evaluate(() => ({ innerWidth: window.innerWidth, innerHeight: window.innerHeight }))
    .catch(() => null);
  if (!p3Icb || p3Icb.innerWidth !== 900 || p3Icb.innerHeight !== 600) {
    return {
      pass: false,
      detail: `Expected Page 3 FXL ICB 900x600, got ${p3Icb ? `${p3Icb.innerWidth}x${p3Icb.innerHeight}` : 'null'}`,
    };
  }

  const page4 = await advanceToEngine(ctx.page, 'foliate-paginator', 2);
  if (!page4 || !page4.frames.some((f) => f.text.includes('Page 4.'))) {
    return { pass: false, detail: 'Expected Page 4 in <foliate-paginator>' };
  }

  const page5 = await advanceToEngine(ctx.page, 'foliate-fxl', 4);
  if (!page5 || !page5.frames.some((f) => f.text.includes('Page 5.'))) {
    return { pass: false, detail: 'Expected Page 5 in <foliate-fxl>' };
  }
  const p5Frame = page5.frames.find((f) => f.text.includes('Page 5.'));
  if (!p5Frame || !p5Frame.box || p5Frame.box.width <= 0 || p5Frame.box.height <= 0) {
    return { pass: false, detail: 'Could not measure Page 5 fixed-layout frame bounding box' };
  }
  const p5Icb = await p5Frame.frame
    .evaluate(() => ({ innerWidth: window.innerWidth, innerHeight: window.innerHeight }))
    .catch(() => null);
  if (!p5Icb || p5Icb.innerWidth !== 900 || p5Icb.innerHeight !== 600) {
    return {
      pass: false,
      detail: `Expected Page 5 FXL ICB 900x600, got ${p5Icb ? `${p5Icb.innerWidth}x${p5Icb.innerHeight}` : 'null'}`,
    };
  }
  const frameCenter = p5Frame.box.x + p5Frame.box.width / 2;
  if (frameCenter >= vpCenter) {
    return {
      pass: false,
      detail: `Expected Page 5 (page-spread-left) on left side of spread, got center x=${Math.round(frameCenter)} vs viewport center ${Math.round(vpCenter)}`,
    };
  }

  return {
    pass: true,
    detail: `Honored page-spread-left (left x=${Math.round(page2LeftCenter)}px), page-spread-right (right x=${Math.round(rightCenterX)}px), and fixed-layout Page 5 left placement across all 5 mixed sections`,
  };
}

async function checkLayRenditionFlowPrePag(ctx) {
  await ctx.page.setViewportSize({ width: 1280, height: 800 });
  try {
    const settled = await waitForReaderSettled(ctx.page);
    if (!settled || settled.kind !== 'frame') {
      return {
        pass: false,
        detail: settled?.kind === 'error' ? `Unexpected error: ${settled.errorText}` : 'Reader did not settle',
      };
    }

    const content1 = await waitForActiveEngine(ctx.page, 'foliate-paginator');
    if (!content1 || content1.flow !== 'scrolled') {
      return {
        pass: false,
        detail: `Expected content 1 in <foliate-paginator flow="scrolled">, got ${JSON.stringify(content1?.flow ?? null)}`,
      };
    }

    const content1Frame = content1.frames[0].frame;
    const wideHeight = await content1Frame
      .evaluate(() => document.body.getBoundingClientRect().height)
      .catch(() => 0);
    await ctx.page.setViewportSize({ width: 600, height: 1000 });
    const reflowedHeight = await pollUntil(async () => {
      const h = await content1Frame
        .evaluate(() => document.body.getBoundingClientRect().height)
        .catch(() => 0);
      return h > wideHeight + 20 ? h : null;
    }, 4000);
    if (!reflowedHeight) {
      const actualNarrow = await content1Frame
        .evaluate(() => document.body.getBoundingClientRect().height)
        .catch(() => 0);
      return {
        pass: false,
        detail: `Content 1 did not reflow on viewport resize 1280x800 -> 600x1000 (wideHeight=${Math.round(wideHeight)}, narrowHeight=${Math.round(actualNarrow)})`,
      };
    }
    await ctx.page.setViewportSize({ width: 1280, height: 800 });

    await ctx.page.locator('#next-section').click();
    const content2 = await waitForActiveEngine(ctx.page, 'foliate-fxl');
    const c2Frame = content2?.frames.find((f) => f.text.includes('own viewport'));
    if (!content2 || !c2Frame) {
      return { pass: false, detail: 'Expected content 2 (pre-paginated) to ignore scrolled-continuous and mount <foliate-fxl>' };
    }
    const c2Icb = await c2Frame.frame
      .evaluate(() => ({ innerWidth: window.innerWidth, innerHeight: window.innerHeight }))
      .catch(() => null);
    if (!c2Icb || c2Icb.innerWidth !== 900 || c2Icb.innerHeight !== 600) {
      return {
        pass: false,
        detail: `Expected content 2 FXL ICB 900x600, got ${c2Icb ? `${c2Icb.innerWidth}x${c2Icb.innerHeight}` : 'null'}`,
      };
    }

    await ctx.page.locator('#next-section').click();
    const content3 = await pollUntil(async () => {
      const active = await waitForActiveEngine(ctx.page, 'foliate-fxl', 1500);
      if (!active) return null;
      const hasP3 = await Promise.all(
        active.frames.map((f) => f.frame.evaluate(() => document.body?.id === 'p3').catch(() => false)),
      );
      return hasP3.some(Boolean) ? active : null;
    }, 5000);
    if (!content3) {
      return { pass: false, detail: 'Expected content 3 (#p3) to render as discrete <foliate-fxl> page' };
    }
    const c3Icb = await content3.frames[0].frame
      .evaluate(() => ({ innerWidth: window.innerWidth, innerHeight: window.innerHeight }))
      .catch(() => null);
    if (!c3Icb || c3Icb.innerWidth !== 900 || c3Icb.innerHeight !== 600) {
      return {
        pass: false,
        detail: `Expected content 3 FXL ICB 900x600, got ${c3Icb ? `${c3Icb.innerWidth}x${c3Icb.innerHeight}` : 'null'}`,
      };
    }

    await ctx.page.locator('#next-section').click();
    const content4 = await waitForActiveEngine(ctx.page, 'foliate-paginator');
    if (!content4 || content4.flow !== 'scrolled' || !content4.frames.some((f) => f.text.includes('End of test.'))) {
      return { pass: false, detail: 'Expected content 4 to return to <foliate-paginator flow="scrolled">' };
    }

    return {
      pass: true,
      detail: `Ignored rendition:flow=scrolled-continuous on pre-paginated content 2 & 3 (<foliate-fxl> 900x600) while keeping content 1 & 4 scrolled (reflowed ${Math.round(wideHeight)}px -> ${Math.round(reflowedHeight)}px)`,
    };
  } finally {
    await ctx.page.setViewportSize({ width: 1280, height: 800 });
  }
}

async function installMutedMolAudioTracker(page) {
  await page.evaluate(() => {
    if (window.__kathaMolAudioTracker) return;
    const OriginalAudio = window.Audio;
    const instances = [];
    window.__kathaMolAudioTracker = {
      instances,
      getLatest() {
        const last = instances[instances.length - 1];
        if (!last) return null;
        return {
          count: instances.length,
          src: last.src || last.currentSrc || '',
          readyState: last.readyState,
          duration: last.duration,
          currentTime: last.currentTime,
          paused: last.paused,
          ended: last.ended,
          decodedBytes:
            typeof last.webkitAudioDecodedByteCount === 'number'
              ? last.webkitAudioDecodedByteCount
              : null,
          error: last.error ? { code: last.error.code, message: last.error.message || '' } : null,
        };
      },
      seekLatest(time, dispatchTimeUpdate = false) {
        const last = instances[instances.length - 1];
        if (!last) return false;
        last.currentTime = time;
        if (dispatchTimeUpdate) {
          last.dispatchEvent(new Event('timeupdate'));
        }
        return true;
      },
    };
    window.Audio = new Proxy(OriginalAudio, {
      construct(target, args, newTarget) {
        const audio = Reflect.construct(target, args, newTarget);
        audio.muted = true;
        instances.push(audio);
        return audio;
      },
    });
  });
}

async function navigateToMolExcerptFrame(page) {
  const settled = await waitForReaderSettled(page);
  if (!settled || settled.kind !== 'frame') {
    return null;
  }
  const hasAlready = await settled.frame
    .evaluate(() => Boolean(document.getElementById('mobyexcerpt')))
    .catch(() => false);
  if (hasAlready) return settled.frame;

  await page.locator('#next-section').click();
  return pollUntil(async () => {
    for (const frame of page.frames()) {
      if (!frame.url().startsWith('blob:')) continue;
      try {
        const found = await frame.evaluate(() => Boolean(document.getElementById('mobyexcerpt')));
        if (found) return frame;
      } catch {
        // Frame navigating
      }
    }
    return null;
  }, 6000);
}

async function waitForMolActiveState(page, expectedId = null, timeoutMs = 8000) {
  return pollUntil(async () => {
    for (const frame of page.frames()) {
      if (!frame.url().startsWith('blob:')) continue;
      try {
        const info = await frame.evaluate(() => {
          const el = document.querySelector('.-epub-media-overlay-active');
          if (!el) return null;
          const style = getComputedStyle(el);
          return {
            id: el.id || null,
            classes: [...el.classList],
            htmlClasses: [...document.documentElement.classList],
            bg: style.backgroundColor,
            color: style.color,
            hasReadAloudAttr: el.hasAttribute('data-katha-read-aloud'),
          };
        });
        if (info && (!expectedId || info.id === expectedId)) {
          return { ...info, frame };
        }
      } catch {
        // Frame navigating
      }
    }
    return null;
  }, timeoutMs);
}

async function waitForMolIdle(page, frame, playbackClass, activeClass, timeoutMs = 8000) {
  return pollUntil(async () => {
    const pressed = await page.locator('#read-aloud-toggle').getAttribute('aria-pressed').catch(() => null);
    if (pressed !== 'false') return null;
    const domClean = await frame
      .evaluate(
        ({ pbClass, actClass }) => {
          const hasHtmlPb = pbClass ? document.documentElement.classList.contains(pbClass) : false;
          const wrappedSvg =
            document.body?.children?.length === 1 &&
            document.body.children[0]?.localName?.toLowerCase() === 'svg'
              ? document.body.children[0]
              : null;
          const hasSvgPb = pbClass && wrappedSvg ? wrappedSvg.classList.contains(pbClass) : false;
          const hasMo = Boolean(document.querySelector('.-epub-media-overlay-active'));
          const hasAct = actClass ? Boolean(document.querySelector(`.${actClass}`)) : false;
          return !hasHtmlPb && !hasSvgPb && !hasMo && !hasAct;
        },
        { pbClass: playbackClass, actClass: activeClass },
      )
      .catch(() => false);
    return domClean ? true : null;
  }, timeoutMs);
}

async function checkMolCss(ctx) {
  const frame = await navigateToMolExcerptFrame(ctx.page);
  if (!frame) return { pass: false, detail: 'Could not navigate to mobydick.xhtml (#mobyexcerpt)' };
  await installMutedMolAudioTracker(ctx.page);

  await ctx.page.locator('#read-aloud-toggle').click();
  const active = await waitForMolActiveState(ctx.page, null, 8000);
  if (!active) {
    return { pass: false, detail: 'Media Overlay playback did not activate any .-epub-media-overlay-active element' };
  }

  const inactiveColor = await active.frame.evaluate(() => {
    const inactive = document.getElementById('c01p0002') || document.body;
    return getComputedStyle(inactive).color;
  });

  if (!active.htmlClasses.includes('rendered-with-mo')) {
    return { pass: false, detail: `Expected <html> to have class "rendered-with-mo", got [${active.htmlClasses.join(', ')}]` };
  }
  if (inactiveColor !== 'rgb(158, 158, 158)') {
    return { pass: false, detail: `Expected inactive text color rgb(158, 158, 158), got ${inactiveColor}` };
  }
  if (!active.classes.includes('active-item')) {
    return { pass: false, detail: `Expected active element #${active.id} to have class "active-item", got [${active.classes.join(', ')}]` };
  }
  if (active.bg !== 'rgb(13, 146, 95)' || active.color !== 'rgb(241, 241, 220)') {
    return {
      pass: false,
      detail: `Expected active span bg=rgb(13, 146, 95) color=rgb(241, 241, 220), got bg=${active.bg} color=${active.color}`,
    };
  }
  if (active.hasReadAloudAttr) {
    return { pass: false, detail: 'Media overlay active element must not carry data-katha-read-aloud="true"' };
  }

  await ctx.page.locator('#read-aloud-stop').click();
  const cleaned = await waitForMolIdle(ctx.page, active.frame, 'rendered-with-mo', 'active-item', 5000);
  if (!cleaned) {
    return { pass: false, detail: 'Stopping playback did not remove rendered-with-mo and active-item classes' };
  }

  return {
    pass: true,
    detail: `Applied rendered-with-mo (${inactiveColor}) on <html> and active-item (${active.bg} / ${active.color}) on #${active.id}, then cleared both on stop`,
  };
}

async function checkMolAudio(ctx) {
  const frame = await navigateToMolExcerptFrame(ctx.page);
  if (!frame) return { pass: false, detail: 'Could not navigate to mobydick.xhtml (#mobyexcerpt)' };
  await installMutedMolAudioTracker(ctx.page);

  await ctx.page.locator('#read-aloud-toggle').click();
  const active = await waitForMolActiveState(ctx.page, 'first', 8000);
  if (!active) {
    return { pass: false, detail: 'Media Overlay did not highlight #first' };
  }
  if (!active.htmlClasses.includes('my-document-playing') || !active.classes.includes('my-active-class')) {
    return {
      pass: false,
      detail: `Expected my-document-playing and my-active-class, got html=[${active.htmlClasses.join(', ')}] el=[${active.classes.join(', ')}]`,
    };
  }

  const audioInfo = await pollUntil(async () => {
    const info = await ctx.page.evaluate(() => window.__kathaMolAudioTracker?.getLatest() ?? null);
    if (
      info &&
      info.src.startsWith('blob:') &&
      info.readyState >= 2 &&
      info.error === null &&
      info.currentTime >= 29.2 &&
      info.currentTime < 44.8
    ) {
      return info;
    }
    return null;
  }, 6000);
  if (!audioInfo) {
    const latest = await ctx.page.evaluate(() => window.__kathaMolAudioTracker?.getLatest() ?? null);
    return { pass: false, detail: `Audio did not start at clipBegin (~29.268s): ${JSON.stringify(latest)}` };
  }

  // Seek just past clipEnd (44.783s) to verify clipEnd triggers book-end -> idle reset
  await ctx.page.evaluate(() => window.__kathaMolAudioTracker?.seekLatest(44.9, true));
  const idle = await waitForMolIdle(ctx.page, active.frame, 'my-document-playing', 'my-active-class', 6000);
  if (!idle) {
    return { pass: false, detail: 'Playback did not transition to idle and clear classes after clipEnd' };
  }

  return {
    pass: true,
    detail: `Played blob: audio from clipBegin (${audioInfo.currentTime.toFixed(2)}s) and transitioned to idle at clipEnd`,
  };
}

async function checkMolAudioNoClipBegin(ctx) {
  const frame = await navigateToMolExcerptFrame(ctx.page);
  if (!frame) return { pass: false, detail: 'Could not navigate to mobydick.xhtml (#mobyexcerpt)' };
  await installMutedMolAudioTracker(ctx.page);

  await ctx.page.locator('#read-aloud-toggle').click();
  const first = await waitForMolActiveState(ctx.page, 'first', 8000);
  if (!first) {
    return { pass: false, detail: 'Media Overlay did not highlight #first when clipBegin is omitted' };
  }

  const audioInfo = await pollUntil(async () => {
    const info = await ctx.page.evaluate(() => window.__kathaMolAudioTracker?.getLatest() ?? null);
    if (
      info &&
      info.src.startsWith('blob:') &&
      info.readyState >= 2 &&
      info.error === null &&
      info.currentTime > 0 &&
      info.currentTime < 10
    ) {
      return info;
    }
    return null;
  }, 6000);
  if (!audioInfo) {
    const latest = await ctx.page.evaluate(() => window.__kathaMolAudioTracker?.getLatest() ?? null);
    return { pass: false, detail: `Audio did not start near 0s when clipBegin is omitted: ${JSON.stringify(latest)}` };
  }

  // Advance past first clipEnd (44.783s) and verify timeupdate advances to #second without stalling
  await ctx.page.evaluate(() => window.__kathaMolAudioTracker?.seekLatest(44.9, true));
  const second = await waitForMolActiveState(ctx.page, 'second', 6000);
  if (!second) {
    return { pass: false, detail: 'Playback stalled instead of advancing from #first to #second on timeupdate' };
  }

  await ctx.page.locator('#read-aloud-stop').click();
  return {
    pass: true,
    detail: `Started omitted clipBegin at ${audioInfo.currentTime.toFixed(2)}s and advanced cleanly from #first to #second`,
  };
}

async function checkMolAudioNoClipEnd(ctx) {
  const frame = await navigateToMolExcerptFrame(ctx.page);
  if (!frame) return { pass: false, detail: 'Could not navigate to mobydick.xhtml (#mobyexcerpt)' };
  await installMutedMolAudioTracker(ctx.page);

  await ctx.page.locator('#read-aloud-toggle').click();
  const first = await waitForMolActiveState(ctx.page, 'first', 8000);
  if (!first) return { pass: false, detail: 'Media Overlay did not highlight #first' };

  await ctx.page.locator('#read-aloud-next').click();
  const second = await waitForMolActiveState(ctx.page, 'second', 8000);
  if (!second) return { pass: false, detail: 'Could not advance to #second (omitted clipEnd)' };

  const audioInfo = await pollUntil(async () => {
    const info = await ctx.page.evaluate(() => window.__kathaMolAudioTracker?.getLatest() ?? null);
    if (
      info &&
      info.src.startsWith('blob:') &&
      info.readyState >= 2 &&
      Number.isFinite(info.duration) &&
      info.duration > 45 &&
      info.currentTime >= 44.7 &&
      info.error === null
    ) {
      return info;
    }
    return null;
  }, 6000);
  if (!audioInfo) {
    const latest = await ctx.page.evaluate(() => window.__kathaMolAudioTracker?.getLatest() ?? null);
    return { pass: false, detail: `Audio for #second did not play cleanly: ${JSON.stringify(latest)}` };
  }

  // Seek near track end so natural 'ended' event fires and transitions to idle
  await ctx.page.evaluate((target) => window.__kathaMolAudioTracker?.seekLatest(target, false), Math.max(audioInfo.currentTime, audioInfo.duration - 0.2));
  const idle = await waitForMolIdle(ctx.page, second.frame, 'rendered-with-mo', 'active-item', 6000);
  if (!idle) {
    return { pass: false, detail: 'Playback with omitted clipEnd did not finish cleanly to idle on audio ended' };
  }

  return {
    pass: true,
    detail: `Played #second without clipEnd to track duration (${audioInfo.duration.toFixed(2)}s) and transitioned to idle`,
  };
}

async function checkMolAudioExceedingClipEnd(ctx) {
  const frame = await navigateToMolExcerptFrame(ctx.page);
  if (!frame) return { pass: false, detail: 'Could not navigate to mobydick.xhtml (#mobyexcerpt)' };
  await installMutedMolAudioTracker(ctx.page);

  await ctx.page.locator('#read-aloud-toggle').click();
  if (!(await waitForMolActiveState(ctx.page, 'first', 8000))) {
    return { pass: false, detail: 'Media Overlay did not highlight #first' };
  }
  await ctx.page.locator('#read-aloud-next').click();
  if (!(await waitForMolActiveState(ctx.page, 'second', 8000))) {
    return { pass: false, detail: 'Media Overlay did not advance to #second' };
  }
  await ctx.page.locator('#read-aloud-next').click();
  const third = await waitForMolActiveState(ctx.page, 'third', 8000);
  if (!third) {
    return { pass: false, detail: 'Media Overlay did not advance to #third' };
  }

  const audio3 = await pollUntil(async () => {
    const info = await ctx.page.evaluate(() => window.__kathaMolAudioTracker?.getLatest() ?? null);
    if (
      info &&
      info.src.startsWith('blob:') &&
      info.readyState >= 2 &&
      Number.isFinite(info.duration) &&
      info.duration > 50 &&
      info.duration < 120 &&
      info.error === null
    ) {
      return info;
    }
    return null;
  }, 6000);
  if (!audio3) {
    const latest = await ctx.page.evaluate(() => window.__kathaMolAudioTracker?.getLatest() ?? null);
    return { pass: false, detail: `Expected mobydick_1.mp3 duration < 120s for #third, got ${JSON.stringify(latest)}` };
  }

  // Verify natural 'ended' on mobydick_1.mp3 advances to #fourth (mobydick_2.mp3)
  await ctx.page.evaluate((target) => window.__kathaMolAudioTracker?.seekLatest(target, false), Math.max(audio3.currentTime, audio3.duration - 0.2));
  const fourthAfterEnded = await waitForMolActiveState(ctx.page, 'fourth', 6000);
  if (!fourthAfterEnded) {
    return { pass: false, detail: 'Audio ended on #third (exceeding clipEnd) did not advance to #fourth in mobydick_2.mp3' };
  }

  // Also verify prev() -> #third and next() -> #fourth advances across audioIndex + 1
  await ctx.page.locator('#read-aloud-prev').click();
  if (!(await waitForMolActiveState(ctx.page, 'third', 6000))) {
    return { pass: false, detail: 'Previous phrase from #fourth did not return to #third' };
  }
  await ctx.page.locator('#read-aloud-next').click();
  if (!(await waitForMolActiveState(ctx.page, 'fourth', 6000))) {
    return { pass: false, detail: 'Next phrase from #third did not advance across audioIndex + 1 to #fourth' };
  }

  await ctx.page.locator('#read-aloud-stop').click();
  return {
    pass: true,
    detail: `Advanced from #third (duration ${audio3.duration.toFixed(2)}s < 120s clipEnd) to #fourth on both ended and next()`,
  };
}

async function checkMolIgnore(ctx) {
  const frame = await navigateToMolExcerptFrame(ctx.page);
  if (!frame) return { pass: false, detail: 'Could not navigate to mobydick.xhtml (#mobyexcerpt)' };

  const state = await frame.evaluate(() => {
    const text = (document.getElementById('mobyexcerpt')?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const htmlClasses = [...document.documentElement.classList];
    const hasActiveClass = Boolean(document.querySelector('.active-item, .-epub-media-overlay-active'));
    const bodyColor = getComputedStyle(document.body).color;
    const firstWord = document.getElementById('c01w00001');
    const firstWordBg = firstWord ? getComputedStyle(firstWord).backgroundColor : '';
    return { text, htmlClasses, hasActiveClass, bodyColor, firstWordBg };
  });

  if (!state.text.includes('Call me Ishmael.')) {
    return { pass: false, detail: 'Expected Moby Dick extract text in mobydick.xhtml' };
  }
  if (state.htmlClasses.includes('rendered-with-mo') || state.hasActiveClass) {
    return { pass: false, detail: 'Inactive Media Overlays leaked overlay classes onto document' };
  }
  if (state.bodyColor === 'rgb(158, 158, 158)' || state.firstWordBg === 'rgb(13, 146, 95)') {
    return {
      pass: false,
      detail: `Inactive Media Overlays altered styling (bodyColor=${state.bodyColor}, firstWordBg=${state.firstWordBg})`,
    };
  }

  return {
    pass: true,
    detail: 'Rendered mobydick.xhtml cleanly with no unintended Media Overlays styling or audio interference',
  };
}

async function navigateToMolSvgFrame(page) {
  const settled = await waitForReaderSettled(page);
  if (!settled || settled.kind !== 'frame') {
    return null;
  }

  const findSvgFrame = async () => {
    for (const frame of page.frames()) {
      if (!frame.url().startsWith('blob:')) continue;
      try {
        const hasSvgExcerpt = await frame.evaluate(() => {
          const excerpt = document.getElementById('mobyexcerpt');
          if (!excerpt) return false;
          const root = document.documentElement;
          const svg =
            root?.localName?.toLowerCase() === 'svg'
              ? root
              : document.body?.children?.length === 1 &&
                  document.body.children[0]?.localName?.toLowerCase() === 'svg'
                ? document.body.children[0]
                : document.querySelector('svg');
          return Boolean(svg && svg.contains(excerpt));
        });
        if (hasSvgExcerpt) return frame;
      } catch {
        // Frame navigating
      }
    }
    return null;
  };

  const already = await findSvgFrame();
  if (already) return already;

  await page.locator('#next-section').click();
  return pollUntil(findSvgFrame, 6000);
}

async function waitForMolSvgActiveState(page, expectedId, timeoutMs = 8000) {
  return pollUntil(async () => {
    for (const frame of page.frames()) {
      if (!frame.url().startsWith('blob:')) continue;
      try {
        const info = await frame.evaluate((targetId) => {
          const el = document.querySelector('.-epub-media-overlay-active');
          if (!el || (targetId && el.id !== targetId)) return null;
          const root = document.documentElement;
          const svg =
            root?.localName?.toLowerCase() === 'svg'
              ? root
              : document.body?.children?.length === 1 &&
                  document.body.children[0]?.localName?.toLowerCase() === 'svg'
                ? document.body.children[0]
                : document.querySelector('svg');
          const elStyle = getComputedStyle(el);
          const textEl = el.querySelector('text');
          const textStyle = textEl ? getComputedStyle(textEl) : null;
          const firstEl = document.getElementById('first');
          return {
            id: el.id || null,
            classes: [...el.classList],
            htmlClasses: root ? [...root.classList] : [],
            svgClasses: svg ? [...svg.classList] : [],
            bg: elStyle.backgroundColor,
            textFontWeight: textStyle ? textStyle.fontWeight : '',
            firstStillActive: Boolean(
              firstEl &&
                (firstEl.classList.contains('active-item') ||
                  firstEl.classList.contains('-epub-media-overlay-active')),
            ),
            hasReadAloudAttr: el.hasAttribute('data-katha-read-aloud'),
          };
        }, expectedId);
        if (info) {
          return { ...info, frame };
        }
      } catch {
        // Frame navigating
      }
    }
    return null;
  }, timeoutMs);
}

async function checkMolTimingSyncSvg(ctx, { expectFxl = false } = {}) {
  const frame = await navigateToMolSvgFrame(ctx.page);
  if (!frame) {
    return { pass: false, detail: 'Could not navigate to mobydick.svg (#mobyexcerpt)' };
  }

  if (expectFxl) {
    const hasFxl = await pollUntil(
      async () => (await ctx.page.evaluate(() => Boolean(document.querySelector('foliate-fxl')))) || null,
      4000,
    );
    if (!hasFxl) {
      return { pass: false, detail: 'Expected <foliate-fxl> engine for pre-paginated SVG Media Overlays' };
    }
  }

  const initialStyle = await frame.evaluate(() => {
    const root = document.documentElement;
    const svg =
      root?.localName?.toLowerCase() === 'svg'
        ? root
        : document.body?.children?.length === 1 &&
            document.body.children[0]?.localName?.toLowerCase() === 'svg'
          ? document.body.children[0]
          : document.querySelector('svg');
    const svgRect = svg ? svg.getBoundingClientRect() : null;
    const textEl = document.querySelector('#first text');
    const textCs = textEl ? getComputedStyle(textEl) : null;
    return {
      hasSvg: Boolean(svg),
      width: svgRect?.width ?? 0,
      height: svgRect?.height ?? 0,
      fontSize: textCs?.fontSize ?? '',
      fill: textCs?.fill ?? '',
    };
  });

  if (
    !initialStyle.hasSvg ||
    initialStyle.width <= 0 ||
    initialStyle.height <= 0 ||
    initialStyle.fontSize !== '5px' ||
    initialStyle.fill !== 'rgb(0, 0, 0)'
  ) {
    return {
      pass: false,
      detail: `mobydick.svg did not render with @import style.css applied (${JSON.stringify(initialStyle)})`,
    };
  }

  await installMutedMolAudioTracker(ctx.page);
  await ctx.page.locator('#read-aloud-toggle').click();

  const first = await waitForMolSvgActiveState(ctx.page, 'first', 8000);
  if (!first) {
    return { pass: false, detail: 'SVG Media Overlay did not highlight #first on playback start' };
  }
  if (!first.htmlClasses.includes('rendered-with-mo') || !first.svgClasses.includes('rendered-with-mo')) {
    return {
      pass: false,
      detail: `Expected rendered-with-mo on both <html> and <svg>, got html=[${first.htmlClasses.join(', ')}] svg=[${first.svgClasses.join(', ')}]`,
    };
  }
  if (!first.classes.includes('active-item') || first.bg !== 'rgb(251, 244, 239)') {
    return {
      pass: false,
      detail: `Expected #first to have active-item with bg rgb(251, 244, 239), got classes=[${first.classes.join(', ')}] bg=${first.bg}`,
    };
  }
  if (first.textFontWeight !== '700' && first.textFontWeight !== 'bold') {
    return {
      pass: false,
      detail: `Expected .rendered-with-mo bold font-weight on SVG text, got ${first.textFontWeight}`,
    };
  }
  if (first.hasReadAloudAttr) {
    return { pass: false, detail: 'SVG Media Overlay target must not carry data-katha-read-aloud="true"' };
  }

  // Verify live, unpaused audio progression before seeking past #first clipEnd (44.783s) to verify synchronization to #second
  const audio = await waitForMolAudioProgression(ctx.page, { timeoutMs: 6000 });
  if (!audio) {
    const latest = await ctx.page.evaluate(() => window.__kathaMolAudioTracker?.getLatest() ?? null);
    return {
      pass: false,
      detail: `SVG Media Overlay audio did not progress in real time: ${JSON.stringify(latest)}`,
    };
  }

  await ctx.page.evaluate(() => window.__kathaMolAudioTracker?.seekLatest(44.9, true));
  const second = await waitForMolSvgActiveState(ctx.page, 'second', 6000);
  if (!second) {
    return { pass: false, detail: 'SVG Media Overlay did not advance from #first to #second' };
  }
  if (
    !second.classes.includes('active-item') ||
    second.firstStillActive ||
    !second.htmlClasses.includes('rendered-with-mo') ||
    !second.svgClasses.includes('rendered-with-mo')
  ) {
    return {
      pass: false,
      detail: `Unexpected #second state after advancing: ${JSON.stringify({
        classes: second.classes,
        firstStillActive: second.firstStillActive,
        htmlClasses: second.htmlClasses,
        svgClasses: second.svgClasses,
      })}`,
    };
  }

  await ctx.page.locator('#read-aloud-stop').click();
  const cleaned = await waitForMolIdle(ctx.page, second.frame, 'rendered-with-mo', 'active-item', 5000);
  if (!cleaned) {
    return { pass: false, detail: 'Stopping SVG Media Overlay did not clear rendered-with-mo and active-item classes' };
  }

  return {
    pass: true,
    detail: `${expectFxl ? '<foliate-fxl> ' : ''}SVG Media Overlay loaded @import style.css, applied rendered-with-mo (font-weight ${first.textFontWeight}) and active-item (${first.bg}), progressed audio (${audio.startTime.toFixed(2)}s -> ${audio.currentTime.toFixed(2)}s), advanced #first -> #second, and cleared classes on stop`,
  };
}

async function waitForFxlEngine(page, timeoutMs = 4000) {
  return pollUntil(
    async () => (await page.evaluate(() => Boolean(document.querySelector('foliate-fxl')))) || null,
    timeoutMs,
  );
}

async function navigateToMolFrameWithId(page, targetId, maxNextClicks = 2) {
  const settled = await waitForReaderSettled(page);
  if (!settled || settled.kind !== 'frame') {
    return null;
  }

  const findFrame = async () => {
    for (const frame of page.frames()) {
      if (!frame.url().startsWith('blob:')) continue;
      try {
        const found = await frame.evaluate((id) => Boolean(document.getElementById(id)), targetId);
        if (found) return frame;
      } catch {
        // Frame navigating
      }
    }
    return null;
  };

  const already = await findFrame();
  if (already) return already;

  for (let i = 0; i < maxNextClicks; i += 1) {
    await page.locator('#next-section').click();
    const frame = await pollUntil(findFrame, 4000);
    if (frame) return frame;
  }
  return null;
}

async function waitForMolAudioProgression(
  page,
  { minCount = 1, excludeSrc = null, minTime = 0, timeoutMs = 8000 } = {},
) {
  let firstSample = null;
  return pollUntil(async () => {
    const info = await page.evaluate(() => window.__kathaMolAudioTracker?.getLatest() ?? null);
    if (
      !info ||
      info.count < minCount ||
      !info.src.startsWith('blob:') ||
      (excludeSrc && info.src === excludeSrc) ||
      info.readyState < 2 ||
      info.error !== null ||
      info.paused ||
      !Number.isFinite(info.currentTime) ||
      info.currentTime < minTime
    ) {
      return null;
    }
    if (!firstSample || firstSample.src !== info.src) {
      firstSample = info;
      return null;
    }
    if (info.currentTime > firstSample.currentTime + 0.01) {
      return {
        ...info,
        startTime: firstSample.currentTime,
      };
    }
    return null;
  }, timeoutMs);
}

async function waitForMolActiveStateMatching(page, predicate, timeoutMs = 8000) {
  return pollUntil(async () => {
    for (const frame of page.frames()) {
      if (!frame.url().startsWith('blob:')) continue;
      try {
        const info = await frame.evaluate(() => {
          const el = document.querySelector('.-epub-media-overlay-active');
          if (!el) return null;
          const style = getComputedStyle(el);
          return {
            id: el.id || null,
            text: (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
            docText: (document.body?.textContent ?? '').replace(/\s+/g, ' ').trim(),
            classes: [...el.classList],
            htmlClasses: [...document.documentElement.classList],
            bg: style.backgroundColor,
            color: style.color,
            hasReadAloudAttr: el.hasAttribute('data-katha-read-aloud'),
          };
        });
        if (info && predicate(info, frame)) {
          return { ...info, frame };
        }
      } catch {
        // Frame navigating
      }
    }
    return null;
  }, timeoutMs);
}

function validateMolOverlayClasses(state, activeClass, playbackClass) {
  if (state.hasReadAloudAttr) {
    return 'Media overlay active element must not carry data-katha-read-aloud="true"';
  }
  if (activeClass && !state.classes.includes(activeClass)) {
    return `Expected active element #${state.id} to have class "${activeClass}", got [${state.classes.join(', ')}]`;
  }
  if (playbackClass && !state.htmlClasses.includes(playbackClass)) {
    return `Expected <html> to have class "${playbackClass}", got [${state.htmlClasses.join(', ')}]`;
  }
  return null;
}

async function checkMolTimingSyncXhtml(ctx, { expectFxl = false, activeClass = null, playbackClass = null } = {}) {
  const frame = await navigateToMolExcerptFrame(ctx.page);
  if (!frame) {
    return { pass: false, detail: 'Could not navigate to mobydick.xhtml (#mobyexcerpt)' };
  }

  if (expectFxl && !(await waitForFxlEngine(ctx.page))) {
    return { pass: false, detail: 'Expected <foliate-fxl> engine for fixed-layout XHTML Media Overlays' };
  }

  await installMutedMolAudioTracker(ctx.page);
  await ctx.page.locator('#read-aloud-toggle').click();

  const pressed = await pollUntil(async () => {
    const val = await ctx.page.locator('#read-aloud-toggle').getAttribute('aria-pressed').catch(() => null);
    return val === 'true' ? true : null;
  }, 4000);
  if (!pressed) {
    return { pass: false, detail: '#read-aloud-toggle did not enter aria-pressed="true" playing state' };
  }

  const first = await waitForMolActiveStateMatching(ctx.page, (info) => Boolean(info.id), 8000);
  if (!first) {
    return { pass: false, detail: 'Media Overlay playback did not activate any .-epub-media-overlay-active element' };
  }
  const classError = validateMolOverlayClasses(first, activeClass, playbackClass);
  if (classError) return { pass: false, detail: classError };

  const audio = await waitForMolAudioProgression(ctx.page, { timeoutMs: 8000 });
  if (!audio) {
    const latest = await ctx.page.evaluate(() => window.__kathaMolAudioTracker?.getLatest() ?? null);
    return { pass: false, detail: `Media Overlay audio did not progress in real time: ${JSON.stringify(latest)}` };
  }

  const next = await waitForMolActiveStateMatching(ctx.page, (info) => Boolean(info.id && info.id !== first.id), 4000);
  if (!next) {
    return {
      pass: false,
      detail: `Media Overlay highlight did not automatically transition away from #${first.id}`,
    };
  }
  const nextClassError = validateMolOverlayClasses(next, activeClass, playbackClass);
  if (nextClassError) return { pass: false, detail: nextClassError };

  await ctx.page.locator('#read-aloud-stop').click();
  const cleaned = await waitForMolIdle(ctx.page, next.frame, playbackClass, activeClass, 5000);
  if (!cleaned) {
    return { pass: false, detail: 'Stopping Media Overlay playback did not return to idle and clear classes' };
  }

  return {
    pass: true,
    detail: `${expectFxl ? '<foliate-fxl> ' : ''}XHTML Media Overlay played blob: audio (${audio.startTime.toFixed(2)}s -> ${audio.currentTime.toFixed(2)}s), transitioned #${first.id} -> #${next.id}, and cleared classes on stop`,
  };
}

async function checkMolTimingSyncFxlPages(ctx) {
  await ctx.page.setViewportSize({ width: 1280, height: 800 });
  const page1Frame = await navigateToMolFrameWithId(ctx.page, 'first', 2);
  if (!page1Frame) {
    return { pass: false, detail: 'Could not navigate to page_001.xhtml (#first)' };
  }
  if (!(await waitForFxlEngine(ctx.page))) {
    return { pass: false, detail: 'Expected <foliate-fxl> engine for mol-timing-synchronization_fxl' };
  }

  await installMutedMolAudioTracker(ctx.page);
  await ctx.page.locator('#read-aloud-toggle').click();

  const pressed = await pollUntil(async () => {
    const val = await ctx.page.locator('#read-aloud-toggle').getAttribute('aria-pressed').catch(() => null);
    return val === 'true' ? true : null;
  }, 4000);
  if (!pressed) {
    return { pass: false, detail: '#read-aloud-toggle did not enter playing state for FXL Media Overlays' };
  }

  const first = await waitForMolActiveState(ctx.page, 'first', 8000);
  if (!first) {
    return { pass: false, detail: 'FXL Media Overlay did not highlight #first on page_001.xhtml' };
  }
  const err1 = validateMolOverlayClasses(first, 'active-item', 'rendered-with-mo');
  if (err1) return { pass: false, detail: err1 };

  const audio = await waitForMolAudioProgression(ctx.page, { minTime: 29.0, timeoutMs: 8000 });
  if (!audio) {
    const latest = await ctx.page.evaluate(() => window.__kathaMolAudioTracker?.getLatest() ?? null);
    return { pass: false, detail: `FXL Media Overlay audio did not progress from clipBegin: ${JSON.stringify(latest)}` };
  }

  // Advance past #first clipEnd (44.783s) to page_002.xhtml#second
  await ctx.page.evaluate(() => window.__kathaMolAudioTracker?.seekLatest(44.9, true));
  const second = await waitForMolActiveState(ctx.page, 'second', 8000);
  if (!second) {
    return { pass: false, detail: 'FXL Media Overlay did not advance from page_001.xhtml#first to page_002.xhtml#second' };
  }
  const err2 = validateMolOverlayClasses(second, 'active-item', 'rendered-with-mo');
  if (err2) return { pass: false, detail: err2 };

  // Advance past #second clipEnd (50.450s) to page_003.xhtml#third (crosses spread boundary)
  await ctx.page.evaluate(() => window.__kathaMolAudioTracker?.seekLatest(50.6, true));
  const third = await waitForMolActiveState(ctx.page, 'third', 8000);
  if (!third) {
    return { pass: false, detail: 'FXL Media Overlay did not advance to page_003.xhtml#third across spread boundary' };
  }
  const err3 = validateMolOverlayClasses(third, 'active-item', 'rendered-with-mo');
  if (err3) return { pass: false, detail: err3 };

  const page3Visible = await pollUntil(async () => {
    try {
      const frameEl = await third.frame.frameElement();
      const box = await frameEl.boundingBox();
      return box && box.width > 0 && box.height > 0 ? box : null;
    } catch {
      return null;
    }
  }, 4000);
  if (!page3Visible) {
    return { pass: false, detail: 'page_003.xhtml frame was not visibly mounted in <foliate-fxl> when #third activated' };
  }

  await ctx.page.locator('#read-aloud-stop').click();
  const cleaned = await waitForMolIdle(ctx.page, third.frame, 'rendered-with-mo', 'active-item', 5000);
  if (!cleaned) {
    return { pass: false, detail: 'Stopping FXL Media Overlay did not return to idle and clear classes' };
  }

  return {
    pass: true,
    detail: `Mounted <foliate-fxl>, progressed audio (${audio.startTime.toFixed(2)}s -> ${audio.currentTime.toFixed(2)}s), and synchronized #first (page_001) -> #second (page_002) -> #third (page_003)`,
  };
}

async function checkMolMultipleAudio(ctx, { expectFxl = false } = {}) {
  const frame = await navigateToMolExcerptFrame(ctx.page);
  if (!frame) {
    return { pass: false, detail: 'Could not navigate to mobydick.xhtml (#mobyexcerpt)' };
  }
  if (expectFxl && !(await waitForFxlEngine(ctx.page))) {
    return { pass: false, detail: 'Expected <foliate-fxl> engine for fixed-layout multiple-audio Media Overlays' };
  }

  await installMutedMolAudioTracker(ctx.page);
  await ctx.page.locator('#read-aloud-toggle').click();

  const first = await waitForMolActiveState(ctx.page, 'first', 8000);
  if (!first) {
    return { pass: false, detail: 'Media Overlay did not highlight #first on mobydick_1.mp3' };
  }
  const err1 = validateMolOverlayClasses(first, 'active-item', 'rendered-with-mo');
  if (err1) return { pass: false, detail: err1 };

  const audio1 = await waitForMolAudioProgression(ctx.page, { minTime: 29.0, timeoutMs: 8000 });
  if (!audio1) {
    const latest = await ctx.page.evaluate(() => window.__kathaMolAudioTracker?.getLatest() ?? null);
    return { pass: false, detail: `First audio track (mobydick_1.mp3) did not progress: ${JSON.stringify(latest)}` };
  }

  // Advance to #third (last par on mobydick_1.mp3: 50.450..87.850)
  await ctx.page.evaluate(() => window.__kathaMolAudioTracker?.seekLatest(51.0, true));
  const third = await waitForMolActiveState(ctx.page, 'third', 8000);
  if (!third) {
    return { pass: false, detail: 'Media Overlay did not advance to #third on mobydick_1.mp3' };
  }

  // Seek past #third clipEnd (87.850s) to trigger transition to mobydick_2.mp3 (#fourth)
  await ctx.page.evaluate(() => window.__kathaMolAudioTracker?.seekLatest(88.0, true));
  const fourth = await waitForMolActiveState(ctx.page, 'fourth', 8000);
  if (!fourth) {
    return { pass: false, detail: 'Media Overlay did not transition from #third (mobydick_1.mp3) to #fourth (mobydick_2.mp3)' };
  }
  const err4 = validateMolOverlayClasses(fourth, 'active-item', 'rendered-with-mo');
  if (err4) return { pass: false, detail: err4 };

  const audio2 = await waitForMolAudioProgression(ctx.page, {
    minCount: audio1.count + 1,
    excludeSrc: audio1.src,
    timeoutMs: 8000,
  });
  if (!audio2) {
    const latest = await ctx.page.evaluate(() => window.__kathaMolAudioTracker?.getLatest() ?? null);
    return {
      pass: false,
      detail: `Second audio track (mobydick_2.mp3) did not load as a distinct blob: audio resource and progress: ${JSON.stringify(latest)}`,
    };
  }

  await ctx.page.locator('#read-aloud-stop').click();
  const cleaned = await waitForMolIdle(ctx.page, fourth.frame, 'rendered-with-mo', 'active-item', 5000);
  if (!cleaned) {
    return { pass: false, detail: 'Stopping multiple-audio Media Overlay did not return to idle and clear classes' };
  }

  return {
    pass: true,
    detail: `${expectFxl ? '<foliate-fxl> ' : ''}Transitioned across distinct audio tracks (track #${audio1.count} ${audio1.startTime.toFixed(2)}s->${audio1.currentTime.toFixed(2)}s -> track #${audio2.count} ${audio2.startTime.toFixed(2)}s->${audio2.currentTime.toFixed(2)}s) for #first -> #third -> #fourth`,
  };
}

async function checkMolMultiDocument(ctx, { expectFxl = false, separateSmil = false } = {}) {
  if (expectFxl) {
    // Use portrait viewport so mobydick_1.xhtml and mobydick_2.xhtml render as separate single pages.
    await ctx.page.setViewportSize({ width: 600, height: 1000 });
  }
  const doc1Frame = await navigateToMolFrameWithId(ctx.page, 'c01s0008', 2);
  if (!doc1Frame) {
    return { pass: false, detail: 'Could not navigate to mobydick_1.xhtml (#c01s0008)' };
  }
  if (expectFxl && !(await waitForFxlEngine(ctx.page))) {
    return { pass: false, detail: 'Expected <foliate-fxl> engine for fixed-layout multi-document Media Overlays' };
  }

  await installMutedMolAudioTracker(ctx.page);
  await toggleReadAloud(ctx.page);

  const first = await waitForMolActiveStateMatching(ctx.page, (info) => Boolean(info.id), 8000);
  if (!first) {
    return { pass: false, detail: 'Media Overlay did not activate highlight in mobydick_1.xhtml' };
  }
  const err1 = validateMolOverlayClasses(first, 'active-item', 'rendered-with-mo');
  if (err1) return { pass: false, detail: err1 };

  const audio1 = await waitForMolAudioProgression(ctx.page, { timeoutMs: 8000 });
  if (!audio1) {
    const latest = await ctx.page.evaluate(() => window.__kathaMolAudioTracker?.getLatest() ?? null);
    return { pass: false, detail: `Audio did not progress in mobydick_1.xhtml: ${JSON.stringify(latest)}` };
  }

  // Advance to the final par of mobydick_1.xhtml (#c01s0008: 97.500..106.450), then cross 106.450 into mobydick_2.xhtml#c01p0002
  await ctx.page.evaluate(() => window.__kathaMolAudioTracker?.seekLatest(98.0, true));
  const lastInDoc1 = await waitForMolActiveState(ctx.page, 'c01s0008', 8000);
  if (!lastInDoc1) {
    return { pass: false, detail: 'Media Overlay did not reach final clip #c01s0008 in mobydick_1.xhtml' };
  }

  await ctx.page.evaluate(() => window.__kathaMolAudioTracker?.seekLatest(106.6, true));
  const doc2Active = await waitForMolActiveState(ctx.page, 'c01p0002', 8000);
  if (!doc2Active) {
    return {
      pass: false,
      detail: `Media Overlay did not auto-advance from mobydick_1.xhtml (${separateSmil ? 'mobydick_1.smil -> mobydick_2.smil' : 'shared mobydick.smil'}) to mobydick_2.xhtml#c01p0002`,
    };
  }
  const err2 = validateMolOverlayClasses(doc2Active, 'active-item', 'rendered-with-mo');
  if (err2) return { pass: false, detail: err2 };

  // For shared-SMIL (mol-support_xhtml-load*), also verify starting playback directly on mobydick_2.xhtml starts in the middle of mobydick.smil (#c01p0002)
  if (!separateSmil) {
    await ctx.page.locator('#read-aloud-stop').click();
    const idleMid = await waitForMolIdle(ctx.page, doc2Active.frame, 'rendered-with-mo', 'active-item', 5000);
    if (!idleMid) {
      return { pass: false, detail: 'Stopping playback on mobydick_2.xhtml did not return to idle' };
    }

    await toggleReadAloud(ctx.page);
    const directDoc2 = await waitForMolActiveState(ctx.page, 'c01p0002', 8000);
    if (!directDoc2) {
      return {
        pass: false,
        detail: 'Starting playback directly on mobydick_2.xhtml did not start at #c01p0002 in the middle of mobydick.smil',
      };
    }
    const audioMid = await waitForMolAudioProgression(ctx.page, { minTime: 106.0, timeoutMs: 8000 });
    if (!audioMid) {
      const latest = await ctx.page.evaluate(() => window.__kathaMolAudioTracker?.getLatest() ?? null);
      return {
        pass: false,
        detail: `Starting playback on mobydick_2.xhtml did not start audio at ~106.45s: ${JSON.stringify(latest)}`,
      };
    }

    await ctx.page.locator('#read-aloud-stop').click();
    const cleaned = await waitForMolIdle(ctx.page, directDoc2.frame, 'rendered-with-mo', 'active-item', 5000);
    if (!cleaned) {
      return { pass: false, detail: 'Stopping playback after mid-SMIL start did not clear classes' };
    }

    return {
      pass: true,
      detail: `${expectFxl ? '<foliate-fxl> ' : ''}Shared-SMIL multi-document playback advanced mobydick_1.xhtml#c01s0008 -> mobydick_2.xhtml#c01p0002 and started mid-SMIL directly at ${audioMid.startTime.toFixed(2)}s`,
    };
  }

  const audio2 = await waitForMolAudioProgression(ctx.page, {
    minCount: audio1.count + 1,
    minTime: 106.0,
    timeoutMs: 8000,
  });
  if (!audio2) {
    const latest = await ctx.page.evaluate(() => window.__kathaMolAudioTracker?.getLatest() ?? null);
    return {
      pass: false,
      detail: `Separate-SMIL handoff to mobydick_2.smil did not load and progress audio at ~106.45s: ${JSON.stringify(latest)}`,
    };
  }

  await ctx.page.locator('#read-aloud-stop').click();
  const cleaned = await waitForMolIdle(ctx.page, doc2Active.frame, 'rendered-with-mo', 'active-item', 5000);
  if (!cleaned) {
    return { pass: false, detail: 'Stopping separate-SMIL playback did not return to idle and clear classes' };
  }

  return {
    pass: true,
    detail: `${expectFxl ? '<foliate-fxl> ' : ''}Separate-SMIL playback auto-advanced mobydick_1.smil (#c01s0008) -> mobydick_2.smil (#c01p0002, ${audio2.startTime.toFixed(2)}s -> ${audio2.currentTime.toFixed(2)}s)`,
  };
}

async function checkMolNavigation(ctx) {
  const ch1Frame = await navigateToMolFrameWithId(ctx.page, 'mo-1', 0);
  if (!ch1Frame) {
    return { pass: false, detail: 'Could not open ch1.xhtml (#mo-1)' };
  }

  await installMutedMolAudioTracker(ctx.page);
  await ctx.page.locator('#read-aloud-toggle').click();

  const ch1Active = await waitForMolActiveStateMatching(
    ctx.page,
    (info) => Boolean(info.id && info.docText.includes('Chapter 1')),
    8000,
  );
  if (!ch1Active) {
    return { pass: false, detail: 'Media Overlay did not highlight an active element in ch1.xhtml' };
  }
  const err1 = validateMolOverlayClasses(ch1Active, 'my-active-item', 'my-document-playing');
  if (err1) return { pass: false, detail: err1 };

  const audio1 = await waitForMolAudioProgression(ctx.page, { timeoutMs: 8000 });
  if (!audio1) {
    const latest = await ctx.page.evaluate(() => window.__kathaMolAudioTracker?.getLatest() ?? null);
    return { pass: false, detail: `ch1.mp3 audio did not progress during active playback: ${JSON.stringify(latest)}` };
  }

  // Open TOC if hidden and click "Chapter 2" while playback is active
  const tocHidden = await ctx.page.evaluate(() => {
    const panel = document.querySelector('#toc-panel');
    return !panel || panel.hasAttribute('hidden');
  });
  if (tocHidden) {
    await ctx.page.locator('#toc-toggle').click();
  }
  const ch2Link = ctx.page.locator('#toc-list a, #toc-list button').filter({ hasText: 'Chapter 2' }).first();
  await ch2Link.waitFor({ state: 'visible', timeout: 5000 });
  await ch2Link.click();

  const ch2Active = await waitForMolActiveStateMatching(
    ctx.page,
    (info) => Boolean(info.id && info.docText.includes('Chapter 2')),
    8000,
  );
  if (!ch2Active) {
    return { pass: false, detail: 'Clicking "Chapter 2" in TOC during active playback did not highlight ch2.xhtml' };
  }
  const err2 = validateMolOverlayClasses(ch2Active, 'my-active-item', 'my-document-playing');
  if (err2) return { pass: false, detail: err2 };

  const pressedAfterNav = await ctx.page.locator('#read-aloud-toggle').getAttribute('aria-pressed').catch(() => null);
  if (pressedAfterNav !== 'true') {
    return { pass: false, detail: `Expected #read-aloud-toggle to remain playing after TOC navigation, got aria-pressed="${pressedAfterNav}"` };
  }

  const audio2 = await waitForMolAudioProgression(ctx.page, {
    minCount: audio1.count + 1,
    excludeSrc: audio1.src,
    timeoutMs: 8000,
  });
  if (!audio2) {
    const latest = await ctx.page.evaluate(() => window.__kathaMolAudioTracker?.getLatest() ?? null);
    return {
      pass: false,
      detail: `ch2.mp3 did not start and progress as a new blob: audio resource after TOC navigation: ${JSON.stringify(latest)}`,
    };
  }

  await ctx.page.locator('#read-aloud-stop').click();
  const cleaned = await waitForMolIdle(ctx.page, ch2Active.frame, 'my-document-playing', 'my-active-item', 5000);
  if (!cleaned) {
    return { pass: false, detail: 'Stopping playback in ch2.xhtml did not return to idle and clear classes' };
  }

  return {
    pass: true,
    detail: `TOC navigation during active playback switched ch1.xhtml (#${ch1Active.id}, track #${audio1.count}) -> ch2.xhtml (#${ch2Active.id}, track #${audio2.count}, ${audio2.startTime.toFixed(2)}s -> ${audio2.currentTime.toFixed(2)}s)`,
  };
}

