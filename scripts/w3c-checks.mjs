// Explicit per-test automated checks for the W3C EPUB 3 reading-system conformance suite.
// Every check verifies the specific behavior described by the W3C test metadata rather than
// a generic file-load check (see docs/TEST_SUITES.md).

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
      const res = await settled.frame.evaluate((sel) => {
        const audio = document.querySelector(sel);
        if (!audio) {
          return { found: false, src: '', readyState: 0, duration: NaN, error: null };
        }
        return {
          found: true,
          src: audio.currentSrc || audio.getAttribute('src') || '',
          readyState: audio.readyState,
          duration: audio.duration,
          error: audio.error ? { code: audio.error.code, message: audio.error.message || '' } : null,
        };
      }, selector);
      return res.found &&
        res.src.startsWith('blob:') &&
        res.readyState >= 1 &&
        Number.isFinite(res.duration) &&
        res.duration > 0 &&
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
        return `src=${src || '(empty)'}, readyState=${audio.readyState}, duration=${audio.duration}, error=${err}`;
      }, selector)
      .catch(() => 'frame evaluation failed');
    return { pass: false, detail: `Audio did not load (${fallback})` };
  }
  return { pass: true, detail: `Loaded audio (duration=${info.duration.toFixed(2)}s, readyState=${info.readyState})` };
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

  await ctx.page.locator('#reading-mode').selectOption('paginated');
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
    description: 'Verifies an inline `<svg>` embedded in an XHTML document renders with a non-zero bounding box.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const rect = await settled.frame.evaluate(() => {
        const svg = document.querySelector('svg');
        if (!svg) return null;
        const r = svg.getBoundingClientRect();
        return { width: r.width, height: r.height };
      });
      if (!rect || rect.width <= 0 || rect.height <= 0) {
        return { pass: false, detail: `Inline SVG not rendered (${JSON.stringify(rect)})` };
      }
      return { pass: true, detail: `Inline SVG rendered (${Math.round(rect.width)}x${Math.round(rect.height)}px)` };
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
    id: 'css-epub-hyphens',
    group: 'css',
    description: 'Verifies inline `-epub-hyphens` (`none`, `manual`, `auto`) normalizes and applies computed `hyphens` styles.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const res = await settled.frame.evaluate(() => {
        const paragraphs = [...document.querySelectorAll('p')];
        const findHyphens = (needle) => {
          const el = paragraphs.find((p) => (p.textContent ?? '').includes(needle));
          return el ? getComputedStyle(el).hyphens : null;
        };
        return {
          body: getComputedStyle(document.body).hyphens,
          none: findHyphens('The nineteenth century'),
          manual: findHyphens('The art\u00ADist'),
          auto: findHyphens('Those who go beneath'),
        };
      });
      if (res.body !== 'none' || res.none !== 'none' || res.manual !== 'manual' || res.auto !== 'auto') {
        return { pass: false, detail: `Computed hyphens mismatch (${JSON.stringify(res)})` };
      }
      return { pass: true, detail: 'Applied -epub-hyphens (none, manual, auto)' };
    },
  },
  {
    id: 'css-epub-line-break',
    group: 'css',
    description: 'Verifies `<style>` `-epub-line-break` (`auto`, `loose`, `normal`, `strict`) applies computed `line-break` styles.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const res = await settled.frame.evaluate(() => {
        const getVal = (sel) => {
          const el = document.querySelector(sel);
          return el ? getComputedStyle(el).lineBreak : null;
        };
        return {
          auto: getVal('p.auto'),
          loose: getVal('p.loose'),
          normal: getVal('p.normal'),
          strict: getVal('p.strict'),
        };
      });
      if (res.auto !== 'auto' || res.loose !== 'loose' || res.normal !== 'normal' || res.strict !== 'strict') {
        return { pass: false, detail: `Computed line-break mismatch (${JSON.stringify(res)})` };
      }
      return { pass: true, detail: 'Applied -epub-line-break (auto, loose, normal, strict)' };
    },
  },
  {
    id: 'css-epub-text-align-last',
    group: 'css',
    description: 'Verifies inline `-epub-text-align-last` (`auto`, `start`, `end`, `left`, `right`, `center`, `justify`) applies computed `text-align-last` styles.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const res = await settled.frame.evaluate(() => {
        const paragraphs = [...document.querySelectorAll('p')];
        const findAlign = (needle) => {
          const el = paragraphs.find((p) => (p.textContent ?? '').includes(needle));
          return el ? getComputedStyle(el).textAlignLast : null;
        };
        return {
          auto: findAlign('Alice was beginning'),
          start: findAlign('So she was considering'),
          end: findAlign('There was nothing so very remarkable'),
          left: findAlign('Alice started to her feet'),
          right: findAlign('The rabbit-hole went straight on'),
          center: findAlign('Either the well was very deep'),
          justify: findAlign('She took down a jar'),
        };
      });
      const expected = {
        auto: 'auto',
        start: 'start',
        end: 'end',
        left: 'left',
        right: 'right',
        center: 'center',
        justify: 'justify',
      };
      for (const [key, val] of Object.entries(expected)) {
        if (res[key] !== val) {
          return { pass: false, detail: `Computed text-align-last mismatch (${JSON.stringify(res)})` };
        }
      }
      return { pass: true, detail: 'Applied -epub-text-align-last (auto, start, end, left, right, center, justify)' };
    },
  },
  {
    id: 'css-epub-text-combine-horizontal',
    group: 'css',
    description: 'Verifies `-epub-text-combine-horizontal` and legacy `-epub-text-combine` (`none`, `horizontal`) map to computed `text-combine-upright` (`none`, `all`).',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const res = await settled.frame.evaluate(() => {
        const getCombine = (sel) => {
          const el = document.querySelector(sel);
          return el ? getComputedStyle(el).textCombineUpright : null;
        };
        return {
          writingMode: getComputedStyle(document.documentElement).writingMode,
          horizNone: getCombine('.epub-text-combine-horizontal-none'),
          horizAll: getCombine('.epub-text-combine-horizontal-all'),
          legacyNone: getCombine('.epub-text-combine-none'),
          legacyHoriz: getCombine('.epub-text-combine-horizontal'),
        };
      });
      if (
        res.writingMode !== 'vertical-rl' ||
        res.horizNone !== 'none' ||
        res.horizAll !== 'all' ||
        res.legacyNone !== 'none' ||
        res.legacyHoriz !== 'all'
      ) {
        return { pass: false, detail: `Computed text-combine-upright mismatch (${JSON.stringify(res)})` };
      }
      return { pass: true, detail: 'Applied -epub-text-combine-horizontal and legacy -epub-text-combine' };
    },
  },
  {
    id: 'css-epub-text-emphasis',
    group: 'css',
    description: 'Verifies `-epub-text-emphasis-style`, `-color`, and `-position` across all spine sections apply computed `text-emphasis-*` styles.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const sec1 = await settled.frame.evaluate(() => {
        const read = (sel) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const cs = getComputedStyle(el);
          return {
            style: cs.textEmphasisStyle,
            color: cs.textEmphasisColor,
            position: cs.textEmphasisPosition,
          };
        };
        return {
          filledDot: read('.emphasis-filled-dot'),
          filledCircle: read('.emphasis-filled-circle'),
          filledDoubleCircle: read('.emphasis-filled-double-circle'),
          filledTriangle: read('.emphasis-filled-double-triangle'),
          filledSesame: read('.emphasis-filled-sesame'),
          charA: read('.emphasis-a'),
          openDot: read('.emphasis-open-dot'),
          blueDot: read('.emphasis-filled-dot-blue'),
          underDot: read('.emphasis-filled-dot-under'),
        };
      });
      const hasStyle = (entry, token) =>
        Boolean(entry && entry.style && entry.style !== 'none' && entry.style.includes(token));
      if (
        !hasStyle(sec1.filledDot, 'dot') ||
        !hasStyle(sec1.filledCircle, 'circle') ||
        !hasStyle(sec1.filledDoubleCircle, 'double-circle') ||
        !hasStyle(sec1.filledTriangle, 'triangle') ||
        !hasStyle(sec1.filledSesame, 'sesame') ||
        !hasStyle(sec1.charA, 'a') ||
        sec1.openDot?.style !== 'open dot' ||
        !hasStyle(sec1.blueDot, 'dot') ||
        sec1.blueDot?.color !== 'rgb(0, 0, 255)' ||
        !hasStyle(sec1.underDot, 'dot') ||
        !sec1.underDot?.position?.includes('under')
      ) {
        return { pass: false, detail: `Section 1 text-emphasis mismatch (${JSON.stringify(sec1)})` };
      }

      await ctx.page.locator('#next-section').click({ timeout: 4000 });
      const frame2 = await waitForChapterFrameWithText(ctx.page, 'forces from the rest of the Greeks', 5000);
      if (!frame2) {
        return { pass: false, detail: 'Section 2 of css-epub-text-emphasis did not render' };
      }
      const sec2 = await frame2.evaluate(() => {
        const el = document.querySelector('.emphasis-filled-dot-over-left');
        if (!el) return null;
        const cs = getComputedStyle(el);
        return { style: cs.textEmphasisStyle, position: cs.textEmphasisPosition };
      });
      if (!hasStyle(sec2, 'dot') || !sec2?.position?.includes('over') || !sec2?.position?.includes('left')) {
        return { pass: false, detail: `Section 2 text-emphasis-position mismatch (${JSON.stringify(sec2)})` };
      }

      await ctx.page.locator('#next-section').click({ timeout: 4000 });
      const frame3 = await waitForChapterFrameWithText(ctx.page, 'emphasis marks appear to the right', 5000);
      if (!frame3) {
        return { pass: false, detail: 'Section 3 of css-epub-text-emphasis did not render' };
      }
      await ctx.page.locator('#next-section').click({ timeout: 4000 });
      const frame4 = await waitForChapterFrameWithText(ctx.page, 'supplicates Jupiter', 5000);
      if (!frame4) {
        return { pass: false, detail: 'Section 4 of css-epub-text-emphasis did not render' };
      }
      const sec4 = await frame4.evaluate(() => {
        const el = document.querySelector('.emphasis-filled-dot-over-right');
        if (!el) return null;
        const cs = getComputedStyle(el);
        return { style: cs.textEmphasisStyle, position: cs.textEmphasisPosition };
      });
      const pos4 = sec4?.position ?? '';
      if (!hasStyle(sec4, 'dot') || !(pos4 === 'over' || pos4 === 'over right' || pos4 === 'right over')) {
        return { pass: false, detail: `Section 4 text-emphasis-position mismatch (${JSON.stringify(sec4)})` };
      }

      return { pass: true, detail: 'Applied -epub-text-emphasis-style, -color, and -position across sections' };
    },
  },
  {
    id: 'css-epub-text-orientation',
    group: 'css',
    description: 'Verifies `-epub-text-orientation` (`mixed`, `upright`, `sideways`, and legacy `sideways-right`) applies computed `text-orientation` styles.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      await ctx.page.locator('#next-section').click({ timeout: 4000 });
      const frame2 = await waitForChapterFrameWithText(ctx.page, 'turned 90 degrees', 5000);
      if (!frame2) {
        return { pass: false, detail: 'Section 2 of css-epub-text-orientation did not render' };
      }
      const res = await frame2.evaluate(() => {
        const getOrient = (sel) => {
          const el = document.querySelector(sel);
          return el ? getComputedStyle(el).textOrientation : null;
        };
        return {
          writingMode: getComputedStyle(document.documentElement).writingMode,
          mixed: getOrient('.text-orientation-mixed'),
          upright: getOrient('.text-orientation-upright'),
          sideways: getOrient('.text-orientation-sideways'),
          sidewaysRight: getOrient('.text-orientation-sideways-right'),
        };
      });
      if (
        res.writingMode !== 'vertical-rl' ||
        res.mixed !== 'mixed' ||
        res.upright !== 'upright' ||
        res.sideways !== 'sideways' ||
        res.sidewaysRight !== 'sideways'
      ) {
        return { pass: false, detail: `Computed text-orientation mismatch (${JSON.stringify(res)})` };
      }
      return { pass: true, detail: 'Applied -epub-text-orientation (mixed, upright, sideways, sideways-right)' };
    },
  },
  {
    id: 'css-epub-text-transform',
    group: 'css',
    description: 'Verifies inline `text-transform: -epub-fullwidth` maps to computed `text-transform: full-width`.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const res = await settled.frame.evaluate(() => {
        const target = [...document.querySelectorAll('p')].find((p) =>
          (p.textContent ?? '').includes('123456abcdef'),
        );
        return {
          writingMode: getComputedStyle(document.documentElement).writingMode,
          textTransform: target ? getComputedStyle(target).textTransform : null,
        };
      });
      if (res.writingMode !== 'vertical-rl' || res.textTransform !== 'full-width') {
        return { pass: false, detail: `Computed text-transform mismatch (${JSON.stringify(res)})` };
      }
      return { pass: true, detail: 'Applied text-transform: -epub-fullwidth -> full-width' };
    },
  },
  {
    id: 'css-epub-text-underline-position',
    group: 'css',
    description: 'Verifies `-epub-text-underline-position` (`auto`, `under`, `under left`, `under right`) across spine sections applies computed `text-underline-position`.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const sec1 = await settled.frame.evaluate(() => getComputedStyle(document.documentElement).textUnderlinePosition);
      if (sec1 !== 'auto') {
        return { pass: false, detail: `Section 1 text-underline-position expected "auto", got "${sec1}"` };
      }

      await ctx.page.locator('#next-section').click({ timeout: 4000 });
      const frame2 = await waitForChapterFrameWithText(ctx.page, 'former fame', 5000);
      if (!frame2) {
        return { pass: false, detail: 'Section 2 of css-epub-text-underline-position did not render' };
      }
      const sec2 = await frame2.evaluate(() => getComputedStyle(document.documentElement).textUnderlinePosition);
      if (sec2 !== 'under') {
        return { pass: false, detail: `Section 2 text-underline-position expected "under", got "${sec2}"` };
      }

      await ctx.page.locator('#next-section').click({ timeout: 4000 });
      const frame3 = await waitForChapterFrameWithText(ctx.page, '或日の暮方の事である', 5000);
      if (!frame3) {
        return { pass: false, detail: 'Section 3 of css-epub-text-underline-position did not render' };
      }
      const sec3 = await frame3.evaluate(() => ({
        writingMode: getComputedStyle(document.documentElement).writingMode,
        pos: getComputedStyle(document.documentElement).textUnderlinePosition,
      }));
      if (sec3.writingMode !== 'vertical-rl' || !sec3.pos.includes('under') || !sec3.pos.includes('left')) {
        return { pass: false, detail: `Section 3 text-underline-position mismatch (${JSON.stringify(sec3)})` };
      }

      await ctx.page.locator('#next-section').click({ timeout: 4000 });
      const frame4 = await waitForChapterFrameWithText(ctx.page, 'sits to the right', 5000);
      if (!frame4) {
        return { pass: false, detail: 'Section 4 of css-epub-text-underline-position did not render' };
      }
      await ctx.page.locator('#next-section').click({ timeout: 4000 });
      const frame5 = await waitForChapterFrameWithText(ctx.page, '羅生門', 5000);
      if (!frame5) {
        return { pass: false, detail: 'Section 5 of css-epub-text-underline-position did not render' };
      }
      const sec5 = await frame5.evaluate(() => ({
        writingMode: getComputedStyle(document.documentElement).writingMode,
        pos: getComputedStyle(document.documentElement).textUnderlinePosition,
      }));
      if (sec5.writingMode !== 'vertical-rl' || !sec5.pos.includes('under') || !sec5.pos.includes('right')) {
        return { pass: false, detail: `Section 5 text-underline-position mismatch (${JSON.stringify(sec5)})` };
      }

      return { pass: true, detail: 'Applied -epub-text-underline-position (auto, under, under left, under right)' };
    },
  },
  {
    id: 'css-epub-word-break',
    group: 'css',
    description: 'Verifies inline `-epub-word-break` (`normal`, `keep-all`, `break-all`) applies computed `word-break` styles.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const res = await settled.frame.evaluate(() => {
        const paragraphs = [...document.querySelectorAll('p')];
        const findBreak = (needle) => {
          const el = paragraphs.find((p) => (p.textContent ?? '').includes(needle));
          return el ? getComputedStyle(el).wordBreak : null;
        };
        return {
          normal: findBreak('The family of Dashwood'),
          keepAll: findBreak('The late owner of this estate'),
          breakAll: findBreak('In the society of his nephew'),
        };
      });
      if (res.normal !== 'normal' || res.keepAll !== 'keep-all' || res.breakAll !== 'break-all') {
        return { pass: false, detail: `Computed word-break mismatch (${JSON.stringify(res)})` };
      }
      return { pass: true, detail: 'Applied -epub-word-break (normal, keep-all, break-all)' };
    },
  },
  {
    id: 'css-epub-writing-mode',
    group: 'css',
    description: 'Verifies inline `-epub-writing-mode` (`horizontal-tb`, `vertical-rl`, `vertical-lr`) across spine sections applies computed `writing-mode`.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const sec1 = await settled.frame.evaluate(() => {
        const target = [...document.querySelectorAll('p')].find((p) =>
          (p.textContent ?? '').includes('renders horizontally'),
        );
        return target ? getComputedStyle(target).writingMode : null;
      });
      if (sec1 !== 'horizontal-tb') {
        return { pass: false, detail: `Section 1 writing-mode expected "horizontal-tb", got "${sec1}"` };
      }

      await ctx.page.locator('#next-section').click({ timeout: 4000 });
      const frame2 = await waitForChapterFrameWithText(ctx.page, 'starting from the right-hand side', 5000);
      if (!frame2) {
        return { pass: false, detail: 'Section 2 of css-epub-writing-mode did not render' };
      }
      const sec2 = await frame2.evaluate(() => getComputedStyle(document.body).writingMode);
      if (sec2 !== 'vertical-rl') {
        return { pass: false, detail: `Section 2 writing-mode expected "vertical-rl", got "${sec2}"` };
      }

      await ctx.page.locator('#next-section').click({ timeout: 4000 });
      const frame3 = await waitForChapterFrameWithText(ctx.page, 'starting from the left-hand side', 5000);
      if (!frame3) {
        return { pass: false, detail: 'Section 3 of css-epub-writing-mode did not render' };
      }
      const sec3 = await frame3.evaluate(() => getComputedStyle(document.body).writingMode);
      if (sec3 !== 'vertical-lr') {
        return { pass: false, detail: `Section 3 writing-mode expected "vertical-lr", got "${sec3}"` };
      }

      return { pass: true, detail: 'Applied -epub-writing-mode (horizontal-tb, vertical-rl, vertical-lr)' };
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
    description: 'Verifies duplicate `<itemref>` entries in the spine are not skipped (`Section 1 of 4` through `Section 4 of 4`).',
    run: async (ctx) => {
      const first = await checkOpensWithExpectedText(ctx, 'displays three identical pages after this one.');
      if (!first.pass) return first;
      const indicator1 = (await ctx.page.locator('#section-indicator').textContent())?.trim() ?? '';
      if (indicator1 !== 'Section 1 of 4') {
        return { pass: false, detail: `Expected "Section 1 of 4", got "${indicator1}"` };
      }
      for (let sec = 2; sec <= 4; sec += 1) {
        await ctx.page.locator('#next-section').click();
        const reached = await pollUntil(async () => {
          const text = (await ctx.page.locator('#section-indicator').textContent())?.trim();
          return text === `Section ${sec} of 4`;
        }, 4000);
        if (!reached) {
          const actual = (await ctx.page.locator('#section-indicator').textContent())?.trim() ?? '';
          return { pass: false, detail: `Expected "Section ${sec} of 4", got "${actual}"` };
        }
        const frame = await waitForChapterFrameWithText(ctx.page, 'This document occurs three times in the spine.', 4000);
        if (!frame) {
          return { pass: false, detail: `Duplicate spine section ${sec} did not render expected content` };
        }
      }
      return { pass: true, detail: 'All 3 duplicate spine references rendered sequentially' };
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
    description: 'Verifies a pre-paginated publication with `page-progression-direction="ltr"` and RTL chapter content paginates left-to-right via `ArrowRight`/`ArrowLeft`.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const hasFxl = await ctx.page.evaluate(() => Boolean(document.querySelector('foliate-fxl')));
      if (!hasFxl) {
        return { pass: false, detail: 'Expected fixed-layout <foliate-fxl> element for pre-paginated book' };
      }
      const page1Frame = await waitForChapterFrameWithText(
        ctx.page,
        'Test passes if document paginates left-to-right (page 1)',
        4000,
      );
      if (!page1Frame) {
        return { pass: false, detail: 'Initial fixed-layout view did not display page 1' };
      }

      await ctx.page.locator('#reader-viewport').focus();
      let reachedPage4 = false;
      for (let step = 0; step < 4; step += 1) {
        await ctx.page.keyboard.press('ArrowRight');
        const page4Frame = await waitForChapterFrameWithText(
          ctx.page,
          'Test passes if document paginates left-to-right (page 4)',
          1500,
        );
        if (page4Frame) {
          reachedPage4 = true;
          break;
        }
      }
      if (!reachedPage4) {
        return { pass: false, detail: 'Pressing ArrowRight did not advance left-to-right to page 4' };
      }

      await ctx.page.keyboard.press('ArrowLeft');
      const wentBack = await pollUntil(async () => {
        const texts = [];
        for (const frame of ctx.page.frames()) {
          if (!frame.url().startsWith('blob:')) continue;
          const t = await frame.evaluate(() => document.documentElement?.textContent ?? '').catch(() => '');
          texts.push(t);
        }
        const combined = texts.join('\n');
        return (
          (combined.includes('(page 2)') || combined.includes('(page 3)') || combined.includes('(page 1)')) &&
          !combined.includes('(page 4)')
        );
      }, 4000);
      if (!wentBack) {
        return { pass: false, detail: 'Pressing ArrowLeft did not move back from page 4' };
      }
      return { pass: true, detail: 'Pre-paginated book paginated left-to-right via ArrowRight/ArrowLeft' };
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
    id: 'pkg-linked-records',
    group: 'pkg',
    description: 'Verifies package metadata title (`Package metadata title!`) and creator (`Matthew Chan`) are processed when a linked ONIX record is present.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      const heading = (await ctx.page.locator('#page-heading').textContent())?.trim() ?? '';
      if (heading !== 'Package metadata title!') {
        return { pass: false, detail: `Expected heading "Package metadata title!", got "${heading}"` };
      }
      const meta = await readLibraryCardMetadata(ctx.page);
      if (!meta) return { pass: false, detail: 'No book entry found in library list' };
      if (meta.titleText.trim() !== 'Package metadata title!' || !meta.fullText.includes('Matthew Chan')) {
        return {
          pass: false,
          detail: `Expected title "Package metadata title!" and creator "Matthew Chan", got ${JSON.stringify(meta)}`,
        };
      }
      return { pass: true, detail: 'Displayed package title "Package metadata title!" and creator "Matthew Chan"' };
    },
  },
  {
    id: 'pkg-spine-duplicate-item-hyperlink',
    group: 'pkg',
    description: 'Verifies clicking a hyperlink to a duplicated spine item navigates to the first duplicate (`Section 2 of 4`).',
    run: async (ctx) => {
      const first = await checkOpensWithExpectedText(ctx, 'navigates to the first of three duplicate');
      if (!first.pass) return first;
      const frame = await waitForChapterFrameWithText(ctx.page, 'navigates to the first of three duplicate', 4000);
      if (!frame) return { pass: false, detail: 'Could not locate initial chapter frame' };
      await frame.locator('a[href="content_002.xhtml"]').click({ timeout: 4000 });
      const reached = await pollUntil(async () => {
        const indicator = (await ctx.page.locator('#section-indicator').textContent())?.trim() ?? '';
        if (indicator !== 'Section 2 of 4') return null;
        const targetFrame = await waitForChapterFrameWithText(
          ctx.page,
          'This document occurs three times in the spine.',
          500,
        );
        return targetFrame ? indicator : null;
      }, 4000);
      if (!reached) {
        const actual = (await ctx.page.locator('#section-indicator').textContent())?.trim() ?? '';
        return { pass: false, detail: `Expected "Section 2 of 4" after clicking link, got "${actual}"` };
      }
      return { pass: true, detail: 'Hyperlink navigated to first duplicate spine item (Section 2 of 4)' };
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
    description: 'Verifies an MP3 `<audio>` element (`aud/001.mp3`) loads from a `blob:` source with `readyState >= 1`, `duration > 0`, and `error === null`.',
    run: (ctx) => checkAudioLoads(ctx, 'audio'),
  },
  {
    id: 'pub-cmt-mp4',
    group: 'pub',
    description: 'Verifies an MP4/AAC `<audio>` element (`aud/001.m4a`) loads from a `blob:` source with `readyState >= 1`, `duration > 0`, and `error === null`.',
    run: (ctx) => checkAudioLoads(ctx, 'audio'),
  },
  {
    id: 'pub-cmt-opus',
    group: 'pub',
    description: 'Verifies an Opus `<audio>` element (`aud/001.opus`) loads from a `blob:` source with `readyState >= 1`, `duration > 0`, and `error === null`.',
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
    id: 'pub-file-urls',
    group: 'pub',
    description: 'Verifies `file://` URL iframes in content do not load any local filesystem content.',
    run: async (ctx) => {
      const settled = await waitForReaderSettled(ctx.page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'No chapter frame rendered' };
      }
      await ctx.page.waitForTimeout(300);
      const info = await settled.frame.evaluate(() => {
        const bodyText = document.body?.textContent ?? '';
        const iframes = [...document.querySelectorAll('iframe')];
        for (const iframe of iframes) {
          try {
            const text = iframe.contentDocument?.body?.textContent?.trim() ?? '';
            if (text.length > 0) {
              return { hasExpectedText: bodyText.includes('none of the local resources are loaded'), count: iframes.length, leakedText: text.slice(0, 80) };
            }
          } catch {
            // Cross-origin / blocked access is safe.
          }
        }
        return { hasExpectedText: bodyText.includes('none of the local resources are loaded'), count: iframes.length, leakedText: '' };
      });
      if (!info.hasExpectedText) {
        return { pass: false, detail: 'Chapter content for pub-file-urls did not render' };
      }
      if (info.leakedText) {
        return { pass: false, detail: `Local file content leaked into iframe: "${info.leakedText}"` };
      }
      return {
        pass: true,
        detail:
          info.count === 0
            ? 'All file:// iframes stripped by sanitizer (zero local files loaded)'
            : `All ${info.count} file:// iframes blocked from loading local files`,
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
];
