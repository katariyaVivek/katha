// Explicit per-criterion automated checks for the DAISY EPUB 3 accessibility test suite.
// Every check verifies the specific behavior described by the DAISY criterion rather than
// a generic file-load shortcut (see docs/TEST_SUITES.md). Uncheckable criteria (e.g. OS-level
// hardware controls or external screen-reader cursor navigation) are intentionally omitted so
// `scripts/daisy-run.mjs` records them as `not_covered`.

const POLL_INTERVAL_MS = 100;
const DEFAULT_WAIT_MS = 10_000;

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
          () =>
            document.readyState === 'complete' &&
            Boolean(document.documentElement) &&
            window.innerWidth > 0 &&
            window.innerHeight > 0,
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

async function waitForChapterFrameWithText(page, expectedText, timeoutMs = DEFAULT_WAIT_MS) {
  return pollUntil(async () => {
    for (const frame of page.frames()) {
      if (!frame.url().startsWith('blob:')) continue;
      try {
        const matched = await frame.evaluate(
          (text) =>
            document.readyState === 'complete' &&
            window.innerWidth > 0 &&
            window.innerHeight > 0 &&
            (document.documentElement?.textContent ?? '').includes(text),
          expectedText,
        );
        if (matched) {
          return frame;
        }
      } catch {
        // Frame may still be navigating.
      }
    }
    return null;
  }, timeoutMs);
}

async function waitForChapterFrameWithSelector(page, selector, timeoutMs = DEFAULT_WAIT_MS) {
  return pollUntil(async () => {
    for (const frame of page.frames()) {
      if (!frame.url().startsWith('blob:')) continue;
      try {
        const found = await frame.evaluate(
          (sel) =>
            document.readyState === 'complete' &&
            window.innerWidth > 0 &&
            window.innerHeight > 0 &&
            Boolean(document.querySelector(sel)),
          selector,
        );
        if (found) return frame;
      } catch {
        // Frame may still be navigating.
      }
    }
    return null;
  }, timeoutMs);
}

async function ensureTocOpen(page) {
  const hidden = await page.locator('#toc-panel').isHidden().catch(() => true);
  if (hidden) {
    await page.locator('#toc-toggle').click();
    await page.locator('#toc-panel').waitFor({ state: 'visible', timeout: 5000 });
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

async function openReadingSettings(page) {
  const panel = page.locator('#typography-panel');
  if (!(await panel.isVisible())) {
    await openMoreMenu(page);
    await page.locator('#typography-toggle').click();
    await panel.waitFor({ state: 'visible', timeout: 5000 });
  }
}

async function toggleNotesPanel(page) {
  const barBtn = page.locator('#notes-toggle');
  if (await barBtn.isVisible()) {
    await barBtn.click();
  } else {
    await openMoreMenu(page);
    await page.locator('#menu-notes-toggle').click();
  }
}

async function openNotesTab(page, tab) {
  const panel = page.locator('#notes-panel');
  if (!(await panel.isVisible())) {
    await toggleNotesPanel(page);
    await panel.waitFor({ state: 'visible', timeout: 5000 });
  }
  const tabBtn = page.locator(tab === 'bookmarks' ? '#notes-tab-bookmarks' : '#notes-tab-highlights');
  if ((await tabBtn.getAttribute('aria-selected')) !== 'true') {
    await tabBtn.click();
  }
}

async function clickTocEntry(page, labelText) {
  await ensureTocOpen(page);
  const contentsTab = page.locator('#toc-tab-contents');
  if (await contentsTab.isVisible().catch(() => false)) {
    const selected = await contentsTab.getAttribute('aria-selected');
    if (selected !== 'true') {
      await contentsTab.click();
    }
  }
  const items = page.locator('#toc-list button, #toc-list a');
  const count = await items.count();
  let partialIndex = -1;
  for (let i = 0; i < count; i += 1) {
    const item = items.nth(i);
    const text = ((await item.textContent()) ?? '').replace(/\s+/g, ' ').trim();
    if (text === labelText) {
      await item.click();
      return true;
    }
    if (partialIndex === -1 && text.includes(labelText)) {
      partialIndex = i;
    }
  }
  if (partialIndex !== -1) {
    await items.nth(partialIndex).click();
    return true;
  }
  return false;
}

const DEFAULT_STUB_VOICES = [
  { voiceURI: 'voice-en-us', name: 'English US', lang: 'en-US', localService: true, default: true },
  { voiceURI: 'voice-de-de', name: 'German Germany', lang: 'de-DE', localService: true, default: false },
  { voiceURI: 'voice-fr-fr', name: 'French France', lang: 'fr-FR', localService: true, default: false },
  { voiceURI: 'voice-it-it', name: 'Italian Italy', lang: 'it-IT', localService: true, default: false },
];

async function installDeterministicSpeechStub(page, voices = DEFAULT_STUB_VOICES) {
  await page.addInitScript((initialVoices) => {
    const spoken = [];
    const utterances = [];
    const events = [];
    const voiceList = initialVoices.map((v) => ({
      voiceURI: v.voiceURI,
      name: v.name,
      lang: v.lang,
      localService: v.localService ?? true,
      default: v.default ?? false,
    }));
    const listeners = new Set();
    let activeUtterance = null;

    class StubSpeechSynthesisUtterance {
      constructor(text = '') {
        this.text = text;
        this.lang = '';
        this.rate = 1;
        this.voice = null;
        this.onend = null;
        this.onerror = null;
        this.onboundary = null;
      }
    }

    const stubSynthesis = {
      speak(utterance) {
        activeUtterance = utterance;
        spoken.push({ text: utterance.text, lang: utterance.lang });
        utterances.push({
          text: utterance.text,
          lang: utterance.lang,
          rate: utterance.rate,
          voiceURI: utterance.voice?.voiceURI ?? null,
        });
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
      getVoices() {
        return [...voiceList];
      },
      addEventListener(type, listener) {
        if (type === 'voiceschanged') listeners.add(listener);
      },
      removeEventListener(type, listener) {
        if (type === 'voiceschanged') listeners.delete(listener);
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
    window.__daisySpeechStub = {
      getSnapshot() {
        return {
          spoken: [...spoken],
          utterances: [...utterances],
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
  }, voices);
}

async function waitForSpeechCount(page, minCount, timeoutMs = 6000) {
  return pollUntil(async () => {
    const snap = await page.evaluate(() => window.__daisySpeechStub?.getSnapshot() ?? null);
    if (snap && snap.utterances.length >= minCount) return snap;
    return null;
  }, timeoutMs);
}

async function waitForMediaOverlayHighlight(page, timeoutMs = 8000) {
  return pollUntil(async () => {
    for (const frame of page.frames()) {
      if (!frame.url().startsWith('blob:')) continue;
      try {
        const hit = await frame.evaluate(() => {
          const el = document.querySelector('.-epub-media-overlay-active, [data-katha-read-aloud="true"]');
          if (!el) return null;
          const style = getComputedStyle(el);
          return {
            id: el.id || null,
            tag: el.tagName.toLowerCase(),
            text: (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
            hasMoClass: el.classList.contains('-epub-media-overlay-active'),
            bg: style.backgroundColor,
          };
        });
        if (hit) return { ...hit, frame };
      } catch {
        // Frame may still be navigating.
      }
    }
    return null;
  }, timeoutMs);
}

async function waitForMediaOverlayHighlightChange(page, previousId, previousText, timeoutMs = 8000) {
  return pollUntil(async () => {
    for (const frame of page.frames()) {
      if (!frame.url().startsWith('blob:')) continue;
      try {
        const hit = await frame.evaluate(() => {
          const el = document.querySelector('.-epub-media-overlay-active, [data-katha-read-aloud="true"]');
          if (!el) return null;
          return {
            id: el.id || null,
            text: (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
            hasMoClass: el.classList.contains('-epub-media-overlay-active'),
          };
        });
        if (hit && ((hit.id && hit.id !== previousId) || (hit.text && hit.text !== previousText))) {
          return { ...hit, frame };
        }
      } catch {
        // Frame may still be navigating.
      }
    }
    return null;
  }, timeoutMs);
}

export function parseSectionIndicator(text) {
  const match = String(text ?? '').match(/Section\s+(\d+)\s+of\s+(\d+)/i);
  if (!match) return null;
  return {
    current: Number.parseInt(match[1], 10),
    total: Number.parseInt(match[2], 10),
  };
}

export function didPaginatedPositionAdvance(before, after, direction) {
  if (!before || !after) return false;
  if (direction === 'forward') {
    if (
      typeof before.sectionIndex === 'number' &&
      typeof after.sectionIndex === 'number' &&
      after.sectionIndex !== before.sectionIndex
    ) {
      return after.sectionIndex > before.sectionIndex;
    }
    return after.sec === before.sec && after.pageNum > before.pageNum;
  }
  if (direction === 'backward') {
    if (
      typeof before.sectionIndex === 'number' &&
      typeof after.sectionIndex === 'number' &&
      after.sectionIndex !== before.sectionIndex
    ) {
      return after.sectionIndex < before.sectionIndex;
    }
    return after.sec === before.sec && after.pageNum < before.pageNum;
  }
  return false;
}

export function isHighlightInVisiblePageViewport(highlight, pageState) {
  if (!highlight || !pageState) return false;
  const { start, end, size } = pageState;
  if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(size) || size <= 0) {
    return false;
  }
  const viewportHeight = highlight.viewportHeight;
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) {
    return false;
  }
  const rects = Array.isArray(highlight.rects) ? highlight.rects : [];
  if (rects.length === 0) return false;

  // foliate-paginator places a leading spacer page at index 0, so content page `p`
  // displays iframe-local horizontal coordinates `[start - size, end - size]`.
  const pageStart = start - size;
  const pageEnd = end - size;

  return rects.some(
    (rect) =>
      rect &&
      Number.isFinite(rect.left) &&
      Number.isFinite(rect.right) &&
      Number.isFinite(rect.top) &&
      Number.isFinite(rect.bottom) &&
      rect.width > 0 &&
      rect.height > 0 &&
      rect.right > pageStart + 1 &&
      rect.left < pageEnd - 1 &&
      rect.bottom > 1 &&
      rect.top < viewportHeight - 1,
  );
}

async function getPaginatedPageState(page) {
  return page.evaluate(() => {
    const paginator = document.querySelector('foliate-paginator');
    const pageNum = typeof paginator?.page === 'number' ? paginator.page : 0;
    const totalPages = typeof paginator?.pages === 'number' ? paginator.pages : 0;
    const size = typeof paginator?.size === 'number' ? paginator.size : 0;
    const start = typeof paginator?.start === 'number' ? paginator.start : 0;
    const end = typeof paginator?.end === 'number' ? paginator.end : 0;
    const sec = (document.querySelector('#section-indicator')?.textContent ?? '').trim();
    const match = sec.match(/Section\s+(\d+)\s+of\s+(\d+)/i);
    return {
      sec,
      sectionIndex: match ? Number.parseInt(match[1], 10) : null,
      sectionTotal: match ? Number.parseInt(match[2], 10) : null,
      pageNum,
      totalPages,
      size,
      start,
      end,
    };
  });
}

async function getMediaOverlayHighlightWithGeometry(page) {
  for (const frame of page.frames()) {
    if (!frame.url().startsWith('blob:')) continue;
    try {
      const hit = await frame.evaluate(() => {
        const el = document.querySelector('.-epub-media-overlay-active, [data-katha-read-aloud="true"]');
        if (!el) return null;
        const rawRects = Array.from(el.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
        const fallbackRect = el.getBoundingClientRect();
        const rectList =
          rawRects.length > 0
            ? rawRects
            : fallbackRect.width > 0 || fallbackRect.height > 0
              ? [fallbackRect]
              : [];
        return {
          id: el.id || null,
          text: (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
          hasMoClass: el.classList.contains('-epub-media-overlay-active'),
          viewportHeight: window.innerHeight,
          rects: rectList.map((r) => ({
            left: r.left,
            right: r.right,
            top: r.top,
            bottom: r.bottom,
            width: r.width,
            height: r.height,
          })),
        };
      });
      if (hit) return { ...hit, frame };
    } catch {
      // Frame may still be navigating.
    }
  }
  return null;
}

async function installMediaOverlayPlaybackRateHook(page, targetRate = 16) {
  await page.addInitScript((rate) => {
    let timeupdates = 0;
    let playCalls = 0;
    let lastCurrentTime = 0;
    let lastPlaybackRate = rate;
    const hooked = new WeakSet();
    const rateDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'playbackRate');
    if (rateDesc?.get && rateDesc?.set) {
      Object.defineProperty(HTMLMediaElement.prototype, 'playbackRate', {
        configurable: true,
        get() {
          return rateDesc.get.call(this);
        },
        set() {
          lastPlaybackRate = rate;
          return rateDesc.set.call(this, rate);
        },
      });
    }
    const origPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...args) {
      playCalls += 1;
      if (rateDesc?.set) {
        rateDesc.set.call(this, rate);
      }
      if (!hooked.has(this)) {
        hooked.add(this);
        this.addEventListener('timeupdate', () => {
          timeupdates += 1;
          lastCurrentTime = this.currentTime;
        });
      }
      return origPlay.apply(this, args);
    };
    window.__daisyAudioProbe = () => ({
      timeupdates,
      playCalls,
      lastCurrentTime,
      lastPlaybackRate,
    });
  }, targetRate);
}

async function collectAllSpeechUtterances(page, maxSteps = 80) {
  for (let i = 0; i < maxSteps; i += 1) {
    const advanced = await page.evaluate(() => window.__daisySpeechStub?.finishCurrent() ?? false);
    if (!advanced) break;
    await page.waitForTimeout(30);
  }
  return page.evaluate(() => window.__daisySpeechStub?.getSnapshot() ?? { spoken: [], utterances: [], events: [] });
}

async function getChapterAXNodes(page) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { frameTree } = await cdp.send('Page.getFrameTree');
    const blobFrameIds = [];
    const collect = (node) => {
      if (node?.frame?.url?.startsWith('blob:')) {
        blobFrameIds.push(node.frame.id);
      }
      for (const child of node?.childFrames ?? []) {
        collect(child);
      }
    };
    collect(frameTree);
    const allNodes = [];
    for (const frameId of blobFrameIds) {
      try {
        const { nodes } = await cdp.send('Accessibility.getFullAXTree', { frameId });
        if (Array.isArray(nodes)) {
          for (const node of nodes) {
            if (node.ignored) continue;
            const props = {};
            for (const prop of node.properties ?? []) {
              if (prop.name === 'details') {
                props.details = prop.value?.relatedNodes?.[0]?.idref ?? prop.value?.value ?? null;
              } else {
                props[prop.name] = prop.value?.value;
              }
            }
            allNodes.push({
              role: node.role?.value ?? '',
              name: node.name?.value ?? '',
              description: node.description?.value ?? '',
              props,
            });
          }
        }
      } catch {
        // Frame may have navigated mid-inspection.
      }
    }
    return allNodes;
  } finally {
    await cdp.detach().catch(() => {});
  }
}

async function inspectMathMLFractionGeometry(frame, mathSelector) {
  return frame.evaluate((sel) => {
    const math = document.querySelector(sel);
    if (!math) return { ok: false, width: 0, height: 0, display: '' };
    const rect = math.getBoundingClientRect();
    const mfrac = math.querySelector('mfrac');
    const mfracChildren = mfrac ? Array.from(mfrac.children) : [];
    const numRect = mfracChildren[0] ? mfracChildren[0].getBoundingClientRect() : null;
    const denRect = mfracChildren[1] ? mfracChildren[1].getBoundingClientRect() : null;
    const msub = math.querySelector('msub');
    const msubChildren = msub ? Array.from(msub.children) : [];
    const baseRect = msubChildren[0] ? msubChildren[0].getBoundingClientRect() : null;
    const subRect = msubChildren[1] ? msubChildren[1].getBoundingClientRect() : null;
    const fractionStacked = Boolean(
      numRect &&
        denRect &&
        numRect.height > 0 &&
        denRect.height > 0 &&
        numRect.top < denRect.top &&
        numRect.bottom <= denRect.top + 4,
    );
    const subscriptLowered = Boolean(
      baseRect &&
        subRect &&
        baseRect.height > 0 &&
        subRect.height > 0 &&
        subRect.bottom > baseRect.bottom - 1 &&
        subRect.top > baseRect.top,
    );
    const displayAttr = math.getAttribute('display') ?? 'inline';
    return {
      ok: rect.width > 0 && rect.height > 0 && fractionStacked && subscriptLowered,
      width: rect.width,
      height: rect.height,
      display: displayAttr,
      computedDisplay: getComputedStyle(math).display,
      hasMfrac: Boolean(mfrac),
      fractionStacked,
      hasMsub: Boolean(msub),
      subscriptLowered,
    };
  }, mathSelector);
}

/**
 * Explicit registry of automated DAISY accessibility checks.
 * Each entry must match a discovered criterion ID and book ID under
 * `.suites/daisy-accessibility/content/` and be documented in `docs/TEST_SUITES.md`.
 */
export const DAISY_CHECKS = [
  // =========================================================================
  // epub30-test-0301: Fundamental Accessibility Tests: Basic Functionality
  // =========================================================================
  {
    id: 'file-110',
    book: 'epub30-test-0301',
    autoLoad: false,
    description:
      'Verifies Katha launches directly into the accessible library view with no account wall and a keyboard-accessible file input.',
    async run({ page }) {
      const libraryVisible = await page.locator('#library-view').isVisible();
      if (!libraryVisible) {
        return { pass: false, detail: '#library-view was not visible on initial launch' };
      }
      const info = await page.evaluate(() => {
        const heading = document.querySelector('#page-heading')?.textContent?.trim() ?? '';
        const input = document.querySelector('#epub-file-input');
        const openBtn = document.querySelector('#open-epub-button');
        const openBtnLabel = openBtn?.textContent?.trim() ?? '';
        const hasPasswordField = Boolean(document.querySelector('input[type="password"]'));
        return {
          heading,
          hasInput: Boolean(input),
          hasOpenButton: Boolean(openBtn) && openBtnLabel.length > 0,
          openBtnLabel,
          hasPasswordField,
        };
      });
      if (!info.hasInput || !info.hasOpenButton || info.hasPasswordField) {
        return {
          pass: false,
          detail: `Unexpected initial shell state: ${JSON.stringify(info)}`,
        };
      }
      return {
        pass: true,
        detail: `Opened directly to accessible library ("${info.heading}") with "${info.openBtnLabel}" button and no login gate`,
      };
    },
  },
  {
    id: 'file-210',
    book: 'epub30-test-0301',
    description:
      'Verifies sideloading epub30-test-0301 opens the reader view with the book title and chapter content rendered.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Reader did not settle on a chapter frame' };
      }
      const heading = ((await page.locator('#page-heading').textContent()) ?? '').trim();
      if (!heading.includes('Fundamental Accessibility Tests')) {
        return { pass: false, detail: `Unexpected book heading: "${heading}"` };
      }
      const hasBodyContent = await settled.frame.evaluate(
        () => Boolean(document.body) && (document.body.innerHTML.trim().length > 0),
      );
      if (!hasBodyContent) {
        return { pass: false, detail: 'Initial chapter frame rendered empty body' };
      }
      return {
        pass: true,
        detail: `Opened "${heading}" and rendered initial spine document`,
      };
    },
  },
  {
    id: 'file-310',
    book: 'epub30-test-0301',
    description:
      'Verifies returning to the library lists the opened book with an accessible open action that re-opens it.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await page.locator('#back-to-library').click();
      await page.locator('#library-view').waitFor({ state: 'visible', timeout: 5000 });

      const bookCard = page.locator('#library-view li', {
        hasText: /Fundamental Accessibility Tests/i,
      });
      const count = await pollUntil(async () => ((await bookCard.count()) > 0 ? bookCard.count() : null), 5000);
      if (!count) {
        return { pass: false, detail: 'Opened book did not appear in #library-view list' };
      }
      await bookCard.first().locator('button').first().click();
      const reopened = await waitForReaderSettled(page);
      if (!reopened || reopened.kind !== 'frame') {
        return { pass: false, detail: 'Selecting book from library failed to re-open reader view' };
      }
      return {
        pass: true,
        detail: 'Book listed in #library-view and re-opened cleanly on activation',
      };
    },
  },
  {
    id: 'nav-005',
    book: 'epub30-test-0301',
    description:
      'Verifies #toc-list renders the nested content hierarchy matching the book TOC structure.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await ensureTocOpen(page);
      const structure = await page.evaluate(() => {
        const list = document.querySelector('#toc-list');
        if (!list) return null;
        const nestedLists = list.querySelectorAll('ol ol, ul ul, li ol, li ul').length;
        const labels = [...list.querySelectorAll('button, a')].map((el) =>
          (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
        );
        return { nestedLists, labels };
      });
      if (!structure) {
        return { pass: false, detail: '#toc-list not found' };
      }
      const required = [
        'Basic Functionality Tests',
        'Navigation Tests',
        'Highlights, Notes and Bookmarks',
        'Supplemental Content',
        'Navigation Test',
      ];
      const missing = required.filter((r) => !structure.labels.some((l) => l.includes(r)));
      if (structure.nestedLists < 3 || missing.length > 0) {
        return {
          pass: false,
          detail: `TOC hierarchy incomplete: nestedLists=${structure.nestedLists}, missing=${missing.join(', ')}`,
        };
      }
      return {
        pass: true,
        detail: `TOC exposes ${structure.labels.length} entries across ${structure.nestedLists} nested lists`,
      };
    },
  },
  {
    id: 'nav-010',
    book: 'epub30-test-0301',
    description:
      'Verifies selecting "Navigation Test" under "Supplemental Content" in the TOC navigates to that section and its return link works.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      const clicked = await clickTocEntry(page, 'Navigation Test');
      if (!clicked) {
        return { pass: false, detail: 'Could not find "Navigation Test" in #toc-list' };
      }
      const targetFrame = await waitForChapterFrameWithSelector(page, '#link-target-1', 6000);
      if (!targetFrame) {
        return { pass: false, detail: 'TOC selection did not navigate to Supplemental Content Navigation Test' };
      }
      const returnLink = targetFrame.locator('a[href*="link-target-1a"]').first();
      await returnLink.click();
      const returnedFrame = await waitForChapterFrameWithSelector(page, '#link-target-1a', 6000);
      if (!returnedFrame) {
        return { pass: false, detail: 'Return link did not navigate back to #link-target-1a' };
      }
      return {
        pass: true,
        detail: 'Navigated via TOC to "Navigation Test" and returned via internal backlink',
      };
    },
  },
  {
    id: 'nav-110',
    book: 'epub30-test-0301',
    description:
      'Verifies the Pages tab exposes all 10 EPUB page-list entries and jumps to a selected print page.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await ensureTocOpen(page);
      await page.locator('#toc-tab-pages').click();
      await page.locator('#toc-tabpanel-pages').waitFor({ state: 'visible', timeout: 5000 });

      const pageItems = page.locator('#page-list button, #page-list a');
      const count = await pageItems.count();
      if (count < 10) {
        return { pass: false, detail: `Expected 10 page-list entries, found ${count}` };
      }

      await page.locator('#page-jump-input').fill('5');
      await page.locator('#page-jump-submit').click();
      const frame = await waitForChapterFrameWithSelector(page, '#nav-110', 6000);
      if (!frame) {
        return { pass: false, detail: 'Jumping to page 5 did not navigate to the section containing page 5' };
      }
      return {
        pass: true,
        detail: `Pages tab lists ${count} print pages and Go-to-Page 5 navigated to the expected chapter`,
      };
    },
  },
  {
    id: 'nav-210',
    book: 'epub30-test-0301',
    description:
      'Verifies navigating forward and backward through reflowed content in paginated mode updates position and returns.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await selectReadingLayout(page, 'paginated');
      await page.waitForTimeout(250);
      const before = await pollUntil(async () => {
        const text = ((await page.locator('#section-indicator').textContent()) ?? '').trim();
        return text.length > 0 ? text : null;
      }, 5000);
      if (!before) {
        return { pass: false, detail: '#section-indicator was empty before navigation' };
      }

      await page.locator('#next-section').click();
      const afterNext = await pollUntil(async () => {
        const text = ((await page.locator('#section-indicator').textContent()) ?? '').trim();
        return text.length > 0 && text !== before ? text : null;
      }, 5000);
      if (!afterNext) {
        const current = ((await page.locator('#section-indicator').textContent()) ?? '').trim();
        return {
          pass: false,
          detail: `Clicking #next-section did not advance #section-indicator (before="${before}", after="${current}")`,
        };
      }

      // foliate-paginator keeps #locked=true for 100ms after #goTo emits relocate.
      await page.waitForTimeout(200);
      await page.locator('#prev-section').click();
      const afterPrev = await pollUntil(async () => {
        const text = ((await page.locator('#section-indicator').textContent()) ?? '').trim();
        return text === before ? text : null;
      }, 5000);
      if (!afterPrev) {
        const current = ((await page.locator('#section-indicator').textContent()) ?? '').trim();
        return {
          pass: false,
          detail: `Clicking #prev-section did not return #section-indicator to start (before="${before}", next="${afterNext}", back="${current}")`,
        };
      }
      return {
        pass: true,
        detail: `Reflowed navigation succeeded (start="${before}", next="${afterNext}", back="${afterPrev}")`,
      };
    },
  },
  {
    id: 'nav-310',
    book: 'epub30-test-0301',
    description:
      'Verifies Katha exposes current book title (#page-heading), section position (#section-indicator), and live navigation status (#status-region).',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      const clicked = await clickTocEntry(page, 'Basic Functionality Tests');
      if (!clicked) {
        return { pass: false, detail: 'Could not navigate to Basic Functionality Tests' };
      }
      const frame = await waitForChapterFrameWithSelector(page, '#nav-310', 6000);
      if (!frame) {
        return { pass: false, detail: 'Could not navigate to chapter frame containing #nav-310' };
      }

      const info = await pollUntil(async () => {
        const heading = ((await page.locator('#page-heading').textContent()) ?? '').trim();
        const indicator = ((await page.locator('#section-indicator').textContent()) ?? '').trim();
        const statusText = ((await page.locator('#status-region').textContent()) ?? '').trim();
        return heading && indicator && statusText ? { heading, indicator, statusText } : null;
      }, 5000);

      if (!info) {
        const heading = ((await page.locator('#page-heading').textContent()) ?? '').trim();
        const indicator = ((await page.locator('#section-indicator').textContent()) ?? '').trim();
        const statusText = ((await page.locator('#status-region').textContent()) ?? '').trim();
        return {
          pass: false,
          detail: `Missing navigation info: heading="${heading}", indicator="${indicator}", status="${statusText}"`,
        };
      }
      return {
        pass: true,
        detail: `Navigation info exposed: title="${info.heading}", position="${info.indicator}", status="${info.statusText}"`,
      };
    },
  },
  {
    id: 'nav-410',
    book: 'epub30-test-0301',
    description:
      'Verifies in-book search for "Taj Mahal" returns 2 results, navigates to the 2nd result, and returns via its backlink.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await page.locator('#search-toggle').click();
      await page.locator('#search-panel').waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('#search-input').fill('Taj Mahal');
      await page.locator('#search-submit').click();

      const results = page.locator('#search-results li button, #search-results li a');
      const count = await pollUntil(async () => {
        const c = await results.count();
        return c >= 2 ? c : null;
      }, 6000);

      if (count !== 2) {
        return { pass: false, detail: `Expected 2 search results for "Taj Mahal", got ${count ?? 0}` };
      }

      await results.nth(1).click();
      const targetFrame = await waitForChapterFrameWithSelector(page, '#link-target-2', 6000);
      if (!targetFrame) {
        return { pass: false, detail: 'Activating 2nd search result did not navigate to supplement.xhtml' };
      }

      await targetFrame.locator('a[href*="link-target-2a"]').first().click();
      const backFrame = await waitForChapterFrameWithSelector(page, '#link-target-2a', 6000);
      if (!backFrame) {
        return { pass: false, detail: 'Return link from search result did not return to #link-target-2a' };
      }
      return {
        pass: true,
        detail: 'Search for "Taj Mahal" returned 2 matches, jumped to 2nd match, and returned cleanly',
      };
    },
  },
  {
    id: 'nav-510',
    book: 'epub30-test-0301',
    description:
      'Verifies moving across chapters from Basic-functionality-tests.xhtml into supplement.xhtml without using the TOC.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await selectReadingLayout(page, 'scrolled');
      await new Promise((r) => setTimeout(r, 200));

      // Navigate to Basic-functionality-tests.xhtml first, then step forward via #next-section without TOC.
      await clickTocEntry(page, 'Basic Functionality Tests');
      await waitForChapterFrameWithSelector(page, '#nav-510', 6000);
      await page.locator('#toc-toggle').click();

      await page.locator('#next-section').click();
      const nextFrame = await waitForChapterFrameWithText(page, 'Supplemental content', 6000);
      if (!nextFrame) {
        return { pass: false, detail: '#next-section did not advance into Supplemental content chapter' };
      }
      return {
        pass: true,
        detail: 'Advanced seamlessly across chapter boundary into Supplemental Content without TOC',
      };
    },
  },
  {
    id: 'anno-010',
    book: 'epub30-test-0301',
    description:
      'Verifies adding a bookmark at the Highlights, Notes and Bookmarks section updates aria-pressed and persists the bookmark.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Highlights, Notes and Bookmarks');
      await waitForChapterFrameWithSelector(page, '#anno-010', 6000);

      const toggle = page.locator('#bookmark-toggle');
      await toggle.click();
      const pressed = await pollUntil(async () => (await toggle.getAttribute('aria-pressed')) === 'true', 4000);
      if (!pressed) {
        return { pass: false, detail: '#bookmark-toggle did not transition to aria-pressed="true"' };
      }
      return {
        pass: true,
        detail: 'Bookmark added at Highlights, Notes and Bookmarks (aria-pressed="true")',
      };
    },
  },
  {
    id: 'anno-110',
    book: 'epub30-test-0301',
    description:
      'Verifies reviewing the bookmarks list, closing it to resume reading, and selecting a bookmark to navigate back to its position.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Highlights, Notes and Bookmarks');
      await waitForChapterFrameWithSelector(page, '#anno-110', 6000);
      await page.locator('#bookmark-toggle').click();
      await pollUntil(
        async () => (await page.locator('#bookmark-toggle').getAttribute('aria-pressed')) === 'true',
        4000,
      );

      // Move to another chapter.
      await clickTocEntry(page, 'Supplemental Content');
      await waitForChapterFrameWithText(page, 'Supplemental Content', 6000);

      // Open bookmarks list, close it to resume, reopen and activate saved bookmark.
      await openNotesTab(page, 'bookmarks');
      const items = page.locator('#bookmarks-list li button');
      const count = await pollUntil(async () => ((await items.count()) > 0 ? items.count() : null), 4000);
      if (!count) {
        return { pass: false, detail: 'Saved bookmark did not appear in #bookmarks-list' };
      }
      await toggleNotesPanel(page);
      await page.locator('#notes-panel').waitFor({ state: 'hidden', timeout: 5000 });

      await openNotesTab(page, 'bookmarks');
      await items.first().click();

      const returned = await waitForChapterFrameWithSelector(page, '#anno-110', 6000);
      if (!returned) {
        return { pass: false, detail: 'Selecting saved bookmark did not navigate back to bookmarked chapter' };
      }
      return {
        pass: true,
        detail: 'Reviewed bookmarks list, closed/reopened panel, and navigated back to saved bookmark',
      };
    },
  },
  {
    id: 'anno-210',
    book: 'epub30-test-0301',
    description:
      'Verifies adding a multi-line note on a selected passage via the Highlights panel.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Add a note');
      await waitForChapterFrameWithSelector(page, '#anno-210', 6000);

      await openNotesTab(page, 'highlights');
      await page.locator('#highlight-select-current').click();

      const noteText = 'Line one of DAISY accessibility note.\nLine two confirming multi-line note storage.';
      await page.locator('#highlight-note-input').fill(noteText);
      await page.locator('#highlight-save-button').click();

      const saved = await pollUntil(async () => {
        const text = (await page.locator('#highlights-list').textContent()) ?? '';
        return text.includes('Line one of DAISY accessibility note.') ? text : null;
      }, 5000);
      if (!saved) {
        return { pass: false, detail: 'Saved note text did not appear in #highlights-list' };
      }
      return {
        pass: true,
        detail: 'Added multi-line note on selected passage and verified it in #highlights-list',
      };
    },
  },
  {
    id: 'anno-310',
    book: 'epub30-test-0301',
    description:
      'Verifies reviewing saved notes in #highlights-panel, closing/reopening, and navigating back to the annotated chapter.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Review and navigate Notes');
      await waitForChapterFrameWithSelector(page, '#anno-310', 6000);

      await openNotesTab(page, 'highlights');
      await page.locator('#highlight-select-current').click();
      await page.locator('#highlight-note-input').fill('DAISY review note target');
      await page.locator('#highlight-save-button').click();
      await pollUntil(
        async () => ((await page.locator('#highlights-list').textContent()) ?? '').includes('DAISY review note target'),
        5000,
      );

      // Navigate away to another chapter.
      await clickTocEntry(page, 'Supplemental Content');
      await waitForChapterFrameWithText(page, 'Supplemental Content', 6000);

      // Open notes list, close to resume, reopen and click note to navigate back.
      await openNotesTab(page, 'highlights');
      await toggleNotesPanel(page);
      await page.locator('#notes-panel').waitFor({ state: 'hidden', timeout: 5000 });

      await openNotesTab(page, 'highlights');
      await page.locator('#highlights-list li button').first().click();

      const returned = await waitForChapterFrameWithSelector(page, '#anno-310', 6000);
      if (!returned) {
        return { pass: false, detail: 'Selecting saved note did not navigate back to the annotated chapter' };
      }
      return {
        pass: true,
        detail: 'Reviewed notes list, closed/reopened panel, and navigated back to annotated section',
      };
    },
  },

  // =========================================================================
  // epub30-test-0302: Fundamental Accessibility Tests: Non-Visual Reading
  // =========================================================================
  {
    id: 'reading-210',
    book: 'epub30-test-0302',
    description:
      'Verifies logical reading order in the Chromium accessibility tree places Paragraph 1 before Paragraph 2 despite CSS float visual reordering.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'All text should be read in the proper order');
      const frame = await waitForChapterFrameWithSelector(page, '#reading-210', 6000);
      if (!frame) {
        return { pass: false, detail: 'Could not navigate to #reading-210' };
      }
      const axNodes = await getChapterAXNodes(page);
      const axIdx1 = axNodes.findIndex((n) => n.name.includes('Paragraph 1:'));
      const axIdx2 = axNodes.findIndex((n) => n.name.includes('Paragraph 2:'));
      if (axIdx1 === -1 || axIdx2 === -1 || axIdx1 >= axIdx2) {
        return {
          pass: false,
          detail: `Expected Paragraph 1 before Paragraph 2 in Chromium AXTree, got indices (${axIdx1}, ${axIdx2}) across ${axNodes.length} AX nodes`,
        };
      }
      return {
        pass: true,
        detail: `Chromium AXTree reading order preserves Paragraph 1 (AX index ${axIdx1}) before Paragraph 2 (AX index ${axIdx2})`,
      };
    },
  },
  {
    id: 'reading-310',
    book: 'epub30-test-0302',
    description:
      'Verifies image #img267 loads with non-zero decoded dimensions and exposes its full alternate text in the DOM and Chromium accessibility tree.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Image alternate text reading');
      const frame = await waitForChapterFrameWithSelector(page, '#img267', 6000);
      if (!frame) {
        return { pass: false, detail: 'Could not locate #img267 in chapter frame' };
      }
      const expectedAlt =
        'Moby Dick with a sailor in his mouth and several with harpoons hanging on him and their ship in the background';
      const imgInfo = await pollUntil(async () => {
        const info = await frame
          .evaluate(() => {
            const img = document.querySelector('#img267');
            return {
              alt: img?.getAttribute('alt') ?? '',
              complete: Boolean(img?.complete),
              naturalWidth: img?.naturalWidth ?? 0,
            };
          })
          .catch(() => null);
        return info && info.complete && info.naturalWidth > 0 ? info : null;
      }, 5000);
      if (!imgInfo || !imgInfo.complete || imgInfo.naturalWidth <= 0) {
        return {
          pass: false,
          detail: `Image #img267 did not decode with non-zero dimensions: ${JSON.stringify(imgInfo)}`,
        };
      }
      if (imgInfo.alt !== expectedAlt) {
        return { pass: false, detail: `Unexpected alt text: "${imgInfo.alt}"` };
      }
      const axNodes = await getChapterAXNodes(page);
      const axImg = axNodes.find((n) => n.role === 'image' && n.name.trim() === expectedAlt);
      if (!axImg) {
        return {
          pass: false,
          detail: `Chromium AXTree did not expose role=image with expected alt text for #img267 (found ${axNodes.filter((n) => n.role === 'image').length} image AXNodes)`,
        };
      }
      return {
        pass: true,
        detail: `Image #img267 decoded (naturalWidth=${imgInfo.naturalWidth}) and exposed exact alt text (${axImg.name.length} chars) in Chromium AXTree`,
      };
    },
  },
  {
    id: 'reading-420',
    book: 'epub30-test-0302',
    description:
      'Verifies activating the epub:type="noteref" footnote link opens #footnote-dialog with footnote content and closes back to reading.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Footnote Reading');
      const frame = await waitForChapterFrameWithSelector(page, '#reading-420', 6000);
      if (!frame) {
        return { pass: false, detail: 'Could not navigate to #reading-420' };
      }
      const noteref = frame.locator('#reading-420 a[href*="#"], #reading-420 a[role="doc-noteref"]').first();
      if ((await noteref.count()) === 0) {
        return { pass: false, detail: 'Footnote reference link not found inside #reading-420' };
      }
      await noteref.click();
      const dialogVisible = await pollUntil(
        () => page.locator('#footnote-dialog').isVisible().catch(() => false),
        5000,
      );
      if (!dialogVisible) {
        return { pass: false, detail: 'Activating footnote reference did not open #footnote-dialog' };
      }
      const dialogText = ((await page.locator('#footnote-dialog').textContent()) ?? '').trim();
      if (dialogText.length < 10) {
        return { pass: false, detail: `Footnote dialog text unexpectedly short: "${dialogText}"` };
      }
      await page.keyboard.press('Escape');
      const closed = await pollUntil(
        () => page.locator('#footnote-dialog').isHidden().catch(() => false),
        4000,
      );
      if (!closed) {
        return { pass: false, detail: 'Pressing Escape did not close #footnote-dialog' };
      }
      return {
        pass: true,
        detail: 'Footnote link opened #footnote-dialog with note content and closed cleanly via Escape',
      };
    },
  },
  {
    id: 'reading-710',
    book: 'epub30-test-0302',
    description:
      'Verifies clicking the internal hyperlink in #reading-710 navigates to supplement.xhtml#link-target-1 and returns via #history-back to #link-target-1a.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Navigate between internal hyperlinks');
      const frame = await waitForChapterFrameWithSelector(page, '#reading-710', 6000);
      if (!frame) {
        return { pass: false, detail: 'Could not navigate to #reading-710' };
      }
      await frame.locator('#reading-710 a[href*="link-target-1"]').first().click();
      const targetFrame = await waitForChapterFrameWithSelector(page, '#link-target-1', 6000);
      if (!targetFrame) {
        return { pass: false, detail: 'Internal hyperlink did not navigate to #link-target-1' };
      }
      // epub30-test-0302 supplement.xhtml#link-target-1 intentionally omits an in-book backlink
      // and instructs testing the reading system's go-back mechanism (#history-back).
      const historyBack = page.locator('#history-back');
      const backReady = await pollUntil(
        async () => (await historyBack.isVisible().catch(() => false)) && !(await historyBack.isDisabled().catch(() => true)),
        5000,
      );
      if (!backReady) {
        return { pass: false, detail: 'Expected #history-back go-back control to be visible and enabled after following internal hyperlink' };
      }
      await historyBack.click();
      const returned = await waitForChapterFrameWithSelector(page, '#link-target-1a', 6000);
      if (!returned) {
        return { pass: false, detail: 'Activating #history-back did not navigate back to #link-target-1a' };
      }
      return {
        pass: true,
        detail: 'Internal hyperlink navigated to #link-target-1 and #history-back returned to #link-target-1a',
      };
    },
  },
  {
    id: 'reading-1210',
    book: 'epub30-test-0302',
    description:
      'Verifies navigating content by headings using Katha Headings tab and next/previous heading controls moves focus and active heading state.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      // Navigate to the main test chapter (Section 1 is cover.xhtml with no headings).
      await clickTocEntry(page, 'Non-Visual Reading Tests');
      const frame = await waitForChapterFrameWithSelector(page, '#reading-1210', 6000);
      if (!frame) {
        return { pass: false, detail: 'Could not navigate to Non-Visual Reading Tests chapter' };
      }

      await ensureTocOpen(page);
      await page.locator('#toc-tab-headings').click();
      await page.locator('#toc-tabpanel-headings').waitFor({ state: 'visible', timeout: 5000 });

      const headingButtons = page.locator('#headings-list button');
      const count = await pollUntil(async () => ((await headingButtons.count()) >= 5 ? headingButtons.count() : null), 5000);
      if (!count) {
        return { pass: false, detail: 'Headings list did not populate in #headings-list' };
      }

      const readHeadingState = async () => {
        const status = ((await page.locator('#status-region').textContent()) ?? '').trim();
        const activeBtn = await page.evaluate(() => {
          const btn = document.querySelector('#headings-list button[aria-current="true"], #headings-list button.is-active');
          return btn ? (btn.textContent ?? '').replace(/\s+/g, ' ').trim() : '';
        });
        const focusedHeading = await frame
          .evaluate(() => {
            const el = document.activeElement;
            const isHeading = Boolean(el && /^h[1-6]$/i.test(el.tagName));
            return isHeading ? (el.textContent ?? '').replace(/\s+/g, ' ').trim() : '';
          })
          .catch(() => '');
        return { status, activeBtn, focusedHeading };
      };

      // Move to the first heading via Next heading, then advance to the next heading, then return via Previous heading.
      await page.locator('#next-heading-button').click();
      const firstMove = await pollUntil(async () => {
        const st = await readHeadingState();
        return /Moved to heading level/i.test(st.status) && (st.activeBtn || st.focusedHeading) ? st : null;
      }, 5000);
      if (!firstMove) {
        const st = await readHeadingState();
        return { pass: false, detail: `First #next-heading-button click did not move to a heading: ${JSON.stringify(st)}` };
      }

      await page.locator('#next-heading-button').click();
      const secondMove = await pollUntil(async () => {
        const st = await readHeadingState();
        return /Moved to heading level/i.test(st.status) && st.status !== firstMove.status ? st : null;
      }, 5000);
      if (!secondMove) {
        const st = await readHeadingState();
        return {
          pass: false,
          detail: `Second #next-heading-button click did not advance heading (first=${JSON.stringify(firstMove)}, after=${JSON.stringify(st)})`,
        };
      }

      await page.locator('#prev-heading-button').click();
      const backMove = await pollUntil(async () => {
        const st = await readHeadingState();
        return st.status === firstMove.status ? st : null;
      }, 5000);
      if (!backMove) {
        const st = await readHeadingState();
        return {
          pass: false,
          detail: `#prev-heading-button did not return to previous heading (expected="${firstMove.status}", got="${st.status}")`,
        };
      }

      return {
        pass: true,
        detail: `Headings panel lists ${count} headings; moved forward ("${firstMove.activeBtn || firstMove.focusedHeading}" -> "${secondMove.activeBtn || secondMove.focusedHeading}") and back`,
      };
    },
  },
  {
    id: 'reading-1310',
    book: 'epub30-test-0302',
    description:
      'Verifies text between "Begin" and "End" in #reading-1310 is selectable and yields the exact passage via window.getSelection().',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Select and copy text');
      const frame = await waitForChapterFrameWithSelector(page, '#reading-1310', 6000);
      if (!frame) {
        return { pass: false, detail: 'Could not navigate to #reading-1310' };
      }
      const selectionResult = await frame.evaluate(() => {
        const sec = document.querySelector('#reading-1310');
        const p = [...(sec?.querySelectorAll('p') ?? [])].find((el) =>
          (el.textContent ?? '').includes('Begin') && (el.textContent ?? '').includes('End'),
        );
        if (!p) return { found: false, userSelect: '', selected: '' };
        const userSelect = getComputedStyle(p).userSelect;
        const range = document.createRange();
        range.selectNodeContents(p);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        return { found: true, userSelect, selected: (sel?.toString() ?? '').replace(/\s+/g, ' ').trim() };
      });
      if (!selectionResult.found || selectionResult.userSelect === 'none') {
        return { pass: false, detail: `Passage not selectable: ${JSON.stringify(selectionResult)}` };
      }
      if (!selectionResult.selected.includes('Begin') || !selectionResult.selected.includes('End')) {
        return { pass: false, detail: `Selection did not capture Begin..End passage` };
      }
      return {
        pass: true,
        detail: `Selected passage (${selectionResult.selected.length} chars, user-select=${selectionResult.userSelect})`,
      };
    },
  },
  {
    id: 'reading-1510',
    book: 'epub30-test-0302',
    initPage: installDeterministicSpeechStub,
    description:
      'Verifies inline lang/xml:lang attributes (de, fr, it) are preserved and Read Aloud switches utterance language and voice automatically.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'TTS Change Languages Automatically');
      const frame = await waitForChapterFrameWithSelector(page, '#reading-1510', 6000);
      if (!frame) {
        return { pass: false, detail: 'Could not navigate to #reading-1510' };
      }
      const langs = await frame.evaluate(() =>
        [...document.querySelectorAll('#reading-1510 [lang]')].map((el) =>
          (el.getAttribute('lang') ?? '').toLowerCase(),
        ),
      );
      if (!langs.includes('de') || !langs.includes('fr') || !langs.includes('it')) {
        return { pass: false, detail: `Expected de/fr/it lang attributes in #reading-1510, got [${langs.join(', ')}]` };
      }

      await page.locator('#read-aloud-toggle').click();
      const first = await waitForSpeechCount(page, 1, 6000);
      if (!first) {
        return { pass: false, detail: 'Read Aloud did not start in #reading-1510' };
      }
      const snap = await collectAllSpeechUtterances(page, 60);
      const deU = snap.utterances.find((u) => u.text.includes('Guten Morgen'));
      const frU = snap.utterances.find((u) => u.text.includes('Bonjour'));
      const itU = snap.utterances.find((u) => u.text.includes('Buongiorno'));
      const endU = snap.utterances.find((u) => u.text.includes('End of language change testing'));
      const ok =
        deU &&
        /^de\b/i.test(deU.lang) &&
        deU.voiceURI === 'voice-de-de' &&
        frU &&
        /^fr\b/i.test(frU.lang) &&
        frU.voiceURI === 'voice-fr-fr' &&
        itU &&
        /^it\b/i.test(itU.lang) &&
        itU.voiceURI === 'voice-it-it' &&
        endU &&
        endU.voiceURI === 'voice-en-us';
      if (!ok) {
        return {
          pass: false,
          detail: `Language switching mismatch in #reading-1510: de=${JSON.stringify(deU)}, fr=${JSON.stringify(frU)}, it=${JSON.stringify(itU)}, end=${JSON.stringify(endU)}`,
        };
      }
      return {
        pass: true,
        detail: `Automatically switched TTS language/voice across de (${deU.voiceURI}), fr (${frU.voiceURI}), it (${itU.voiceURI}), and back to ${endU.voiceURI}`,
      };
    },
  },

  // =========================================================================
  // epub30-test-0303: Fundamental Accessibility Tests: Visual Adjustments
  // =========================================================================
  {
    id: 'visual-010',
    book: 'epub30-test-0303',
    description:
      'Verifies increasing and decreasing font size scales headings, paragraphs, list items, and table cells uniformly.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Change font size');
      const testFrame = await waitForChapterFrameWithSelector(page, '#visual-010', 6000);
      if (!testFrame) {
        return { pass: false, detail: 'Could not navigate to #visual-010' };
      }
      await testFrame.locator('#visual-010 a[href*="sample-text"]').first().click();
      const frame = await waitForChapterFrameWithSelector(page, '#sample-text', 6000);
      if (!frame) {
        return { pass: false, detail: 'Could not navigate to supplement.xhtml#sample-text' };
      }

      const measure = () =>
        frame.evaluate(() => {
          const px = (sel) => {
            const el = document.querySelector(sel);
            return el ? parseFloat(getComputedStyle(el).fontSize) : 0;
          };
          return {
            h: px('#sample-text h1, #sample-text h2, #sample-text h3'),
            p: px('#sample-text p'),
            li: px('#sample-text li'),
          };
        });

      const base = await measure();
      await openReadingSettings(page);
      await page.locator('#typography-font-size-increase').click();
      await page.locator('#typography-font-size-increase').click();
      await new Promise((r) => setTimeout(r, 250));
      const larger = await measure();

      await page.locator('#typography-font-size-decrease').click();
      await page.locator('#typography-font-size-decrease').click();
      await new Promise((r) => setTimeout(r, 250));
      const restored = await measure();

      const allGrew = larger.h > base.h && larger.p > base.p && larger.li > base.li;
      const allShrank = restored.h < larger.h && restored.p < larger.p && restored.li < larger.li;
      if (!allGrew || !allShrank) {
        return {
          pass: false,
          detail: `Font size did not scale uniformly: base=${JSON.stringify(base)}, larger=${JSON.stringify(larger)}, restored=${JSON.stringify(restored)}`,
        };
      }
      return {
        pass: true,
        detail: `Scaled h/p/li up (${base.p}px -> ${larger.p}px) and back down (${restored.p}px)`,
      };
    },
  },
  {
    id: 'visual-110',
    book: 'epub30-test-0303',
    description:
      'Verifies switching themes (light, sepia, dark) updates both foreground and background colors in reader content.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      const frame = settled.frame;
      await openReadingSettings(page);

      const readColors = () =>
        frame.evaluate(() => {
          const style = getComputedStyle(document.body);
          return { bg: style.backgroundColor, fg: style.color };
        });

      await page.locator('#typography-theme').selectOption('light');
      await new Promise((r) => setTimeout(r, 150));
      const light = await readColors();

      await page.locator('#typography-theme').selectOption('dark');
      await new Promise((r) => setTimeout(r, 150));
      const dark = await readColors();

      if (light.bg === dark.bg || light.fg === dark.fg) {
        return {
          pass: false,
          detail: `Theme switch did not change colors: light=${JSON.stringify(light)}, dark=${JSON.stringify(dark)}`,
        };
      }
      return {
        pass: true,
        detail: `Theme changed colors cleanly (light ${light.fg} on ${light.bg} -> dark ${dark.fg} on ${dark.bg})`,
      };
    },
  },
  {
    id: 'visual-310',
    book: 'epub30-test-0303',
    description:
      'Verifies high-contrast theme applies distinct high-contrast colors to UI and book content without inverting images.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Enlarge SVG image');
      const frame = await waitForChapterFrameWithSelector(page, '#visual-710 img', 6000);
      if (!frame) {
        return { pass: false, detail: 'Could not locate test chapter with #visual-710 img' };
      }

      await openReadingSettings(page);
      await page.locator('#typography-theme').selectOption('light');
      await new Promise((r) => setTimeout(r, 150));
      const lightUi = await page.evaluate(() => {
        const style = getComputedStyle(document.documentElement);
        return { bg: style.backgroundColor, fg: style.color };
      });
      const lightBook = await frame.evaluate(() => {
        const style = getComputedStyle(document.body);
        return { bg: style.backgroundColor, fg: style.color };
      });

      await page.locator('#typography-theme').selectOption('high-contrast');
      await new Promise((r) => setTimeout(r, 200));

      const hcUi = await page.evaluate(() => {
        const style = getComputedStyle(document.documentElement);
        return {
          rootTheme: document.documentElement.getAttribute('data-theme'),
          bg: style.backgroundColor,
          fg: style.color,
        };
      });
      const hcBook = await frame.evaluate(() => {
        const bodyStyle = getComputedStyle(document.body);
        const img = document.querySelector('#visual-710 img');
        return {
          bg: bodyStyle.backgroundColor,
          fg: bodyStyle.color,
          hasImg: Boolean(img),
          imgFilter: img ? getComputedStyle(img).filter : null,
        };
      });

      if (!hcBook.hasImg) {
        return { pass: false, detail: 'Expected #visual-710 img to be present in chapter frame' };
      }
      const uiDistinct =
        hcUi.bg !== 'rgba(0, 0, 0, 0)' &&
        hcUi.fg !== hcUi.bg &&
        hcUi.bg !== lightUi.bg &&
        hcUi.fg !== lightUi.fg;
      const bookDistinct =
        hcBook.bg !== 'rgba(0, 0, 0, 0)' &&
        hcBook.fg !== hcBook.bg &&
        hcBook.bg !== lightBook.bg &&
        hcBook.fg !== lightBook.fg;
      if (hcUi.rootTheme !== 'high-contrast' || hcBook.imgFilter !== 'none' || !uiDistinct || !bookDistinct) {
        return {
          pass: false,
          detail: `High-contrast mismatch: ui=${JSON.stringify(hcUi)} (light=${JSON.stringify(lightUi)}), book=${JSON.stringify(hcBook)} (light=${JSON.stringify(lightBook)})`,
        };
      }
      return {
        pass: true,
        detail: `High-contrast theme applied to UI (${hcUi.fg} on ${hcUi.bg}) and book (${hcBook.fg} on ${hcBook.bg}) with un-inverted image (filter=${hcBook.imgFilter})`,
      };
    },
  },
  {
    id: 'visual-410',
    book: 'epub30-test-0303',
    description:
      'Verifies magnifying root UI font size (200%) scales multiple toolbar and panel controls uniformly without horizontal overflow.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await ensureTocOpen(page);
      const controlSelectors = [
        '#toc-toggle',
        '#search-toggle',
        '#read-aloud-toggle',
        '#more-menu-button',
        '#toc-tab-contents',
      ];
      const measureControls = () =>
        page.evaluate((selectors) => {
          const sizes = {};
          for (const sel of selectors) {
            const el = document.querySelector(sel);
            sizes[sel] = el ? parseFloat(getComputedStyle(el).fontSize) : 0;
          }
          return {
            sizes,
            overflow: document.documentElement.scrollWidth - window.innerWidth,
          };
        }, controlSelectors);

      const before = await measureControls();
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '200%';
      });
      await new Promise((r) => setTimeout(r, 200));
      const after = await measureControls();

      const unscaled = controlSelectors.filter(
        (sel) => !(before.sizes[sel] > 0 && after.sizes[sel] > before.sizes[sel] * 1.5),
      );
      if (unscaled.length > 0 || after.overflow > 0) {
        return {
          pass: false,
          detail: `UI magnification failed: unscaled=[${unscaled.join(', ')}], before=${JSON.stringify(before.sizes)}, after=${JSON.stringify(after.sizes)}, overflow=${after.overflow}px`,
        };
      }
      return {
        pass: true,
        detail: `Scaled ${controlSelectors.length} toolbar/panel controls uniformly (${before.sizes['#toc-toggle']}px -> ${after.sizes['#toc-toggle']}px, overflow=${after.overflow}px)`,
      };
    },
  },
  {
    id: 'visual-510',
    book: 'epub30-test-0303',
    description:
      'Verifies switching Reading settings Font between serif and sans-serif updates chapter body fontFamily.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      const frame = settled.frame;
      await openReadingSettings(page);

      await page.locator('#typography-font').selectOption('serif');
      await new Promise((r) => setTimeout(r, 150));
      const serifFont = await frame.evaluate(() => getComputedStyle(document.body).fontFamily);

      await page.locator('#typography-font').selectOption('sans-serif');
      await new Promise((r) => setTimeout(r, 150));
      const sansFont = await frame.evaluate(() => getComputedStyle(document.body).fontFamily);

      if (serifFont === sansFont || !sansFont.toLowerCase().includes('sans')) {
        return {
          pass: false,
          detail: `Font family did not switch between serif ("${serifFont}") and sans-serif ("${sansFont}")`,
        };
      }
      return {
        pass: true,
        detail: `Switched font cleanly ("${serifFont}" -> "${sansFont}")`,
      };
    },
  },
  {
    id: 'visual-550',
    book: 'epub30-test-0303',
    description:
      'Verifies block and inline MathML render in #visual-550, scale proportionally with font size, and adopt theme colors.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Viewing MathML');
      const frame = await waitForChapterFrameWithSelector(page, '#visual-550 math', 6000);
      if (!frame) {
        return { pass: false, detail: 'Could not find <math> inside #visual-550' };
      }

      const measureMath = () =>
        frame.evaluate(() => {
          const maths = [...document.querySelectorAll('#visual-550 math')];
          const first = maths[0];
          const rect = first ? first.getBoundingClientRect() : null;
          const color = first ? getComputedStyle(first).color : '';
          return { count: maths.length, width: rect?.width ?? 0, height: rect?.height ?? 0, color };
        });

      const base = await pollUntil(async () => {
        const m = await measureMath().catch(() => null);
        return m && m.count >= 2 && m.width > 0 && m.height > 0 ? m : null;
      }, 5000);
      if (!base) {
        const last = await measureMath().catch(() => null);
        return { pass: false, detail: `MathML did not render with non-zero dimensions: ${JSON.stringify(last)}` };
      }

      await openReadingSettings(page);
      await page.locator('#typography-font-size-increase').click();
      await page.locator('#typography-font-size-increase').click();
      await page.locator('#typography-theme').selectOption('dark');
      await new Promise((r) => setTimeout(r, 250));

      const updated = await measureMath();
      if (updated.height <= base.height || updated.color === base.color) {
        return {
          pass: false,
          detail: `MathML did not scale or recolor: base=${JSON.stringify(base)}, updated=${JSON.stringify(updated)}`,
        };
      }
      return {
        pass: true,
        detail: `${base.count} MathML expressions scaled (height ${base.height.toFixed(1)}px -> ${updated.height.toFixed(1)}px) and adopted dark theme color`,
      };
    },
  },

  // =========================================================================
  // epub30-test-0304: Fundamental Accessibility Tests: Read Aloud
  // =========================================================================
  {
    id: 'ReadAloud-010',
    book: 'epub30-test-0304',
    initPage: installDeterministicSpeechStub,
    description:
      'Verifies activating #read-aloud-toggle initiates text-to-speech playback and speaks book content.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'The content can be read aloud');
      await waitForChapterFrameWithSelector(page, '#ReadAloud-010', 6000);
      await page.locator('#toc-toggle').click();
      await page.locator('#read-aloud-toggle').click();
      const snap = await waitForSpeechCount(page, 1);
      if (!snap) {
        return { pass: false, detail: 'Activating Read Aloud did not speak any utterance' };
      }
      const pressed = await page.locator('#read-aloud-toggle').getAttribute('aria-pressed');
      if (pressed !== 'true') {
        return { pass: false, detail: `#read-aloud-toggle aria-pressed="${pressed}", expected "true"` };
      }
      return {
        pass: true,
        detail: `Read Aloud started and spoke "${snap.utterances[0].text.slice(0, 60)}"`,
      };
    },
  },
  {
    id: 'ReadAloud-110',
    book: 'epub30-test-0304',
    initPage: installDeterministicSpeechStub,
    description:
      'Verifies pausing and resuming Read Aloud continues at the same utterance text and index without restarting or skipping.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Stop and resume reading');
      const frame = await waitForChapterFrameWithSelector(page, '#ReadAloud-110', 6000);
      if (!frame) {
        return { pass: false, detail: 'Could not navigate to #ReadAloud-110' };
      }
      await page.locator('#toc-toggle').click();
      await page.locator('#read-aloud-toggle').click();
      const snap1 = await waitForSpeechCount(page, 1);
      if (!snap1) {
        return { pass: false, detail: 'Read Aloud did not start' };
      }
      // Advance to the second utterance so restarting from index 0 would be caught.
      await page.evaluate(() => window.__daisySpeechStub.finishCurrent());
      const snapBeforePause = await waitForSpeechCount(page, 2, 4000);
      if (!snapBeforePause) {
        return { pass: false, detail: 'Read Aloud did not advance to utterance #2 before pause' };
      }
      const pausedIndex = snapBeforePause.utterances.length - 1;
      const pausedText = snapBeforePause.utterances[pausedIndex].text;
      const readHighlight = () =>
        frame
          .evaluate(() => {
            const el = document.querySelector('[data-katha-read-aloud="true"]');
            return el ? (el.textContent ?? '').replace(/\s+/g, ' ').trim() : '';
          })
          .catch(() => '');
      const highlightBeforePause = await pollUntil(async () => {
        const txt = await readHighlight();
        return txt.length > 0 ? txt : null;
      }, 4000);

      // Pause via toggle, then resume via toggle.
      await page.locator('#read-aloud-toggle').click();
      await new Promise((r) => setTimeout(r, 150));
      await page.locator('#read-aloud-toggle').click();
      await new Promise((r) => setTimeout(r, 150));

      const snapAfterResume = await page.evaluate(() => window.__daisySpeechStub?.getSnapshot());
      const hasPause = snapAfterResume?.events?.includes('pause');
      const hasResume = snapAfterResume?.events?.includes('resume');
      const sameCountAndText =
        snapAfterResume &&
        snapAfterResume.hasActive &&
        snapAfterResume.utterances.length === snapBeforePause.utterances.length &&
        snapAfterResume.utterances[pausedIndex]?.text === pausedText;
      const highlightAfterResume = await readHighlight();
      if (!hasPause || !hasResume || !sameCountAndText) {
        return {
          pass: false,
          detail: `Pause/resume position mismatch: beforeCount=${snapBeforePause.utterances.length}, afterCount=${snapAfterResume?.utterances?.length}, hasActive=${snapAfterResume?.hasActive}, events=[${(snapAfterResume?.events ?? []).join(', ')}]`,
        };
      }
      if (highlightBeforePause && highlightAfterResume !== highlightBeforePause) {
        return {
          pass: false,
          detail: `Highlight shifted across pause/resume ("${highlightBeforePause.slice(0, 40)}" -> "${highlightAfterResume.slice(0, 40)}")`,
        };
      }

      // Finishing the resumed utterance must advance to the next utterance (index + 1), not restart at index 0.
      await page.evaluate(() => window.__daisySpeechStub.finishCurrent());
      const snapNext = await waitForSpeechCount(page, snapBeforePause.utterances.length + 1, 4000);
      if (!snapNext) {
        return { pass: false, detail: 'Resumed utterance did not advance to next utterance on completion' };
      }
      const nextText = snapNext.utterances[snapNext.utterances.length - 1].text;
      if (nextText === snap1.utterances[0].text || nextText === pausedText) {
        return {
          pass: false,
          detail: `After resume, next utterance unexpectedly repeated earlier text ("${nextText.slice(0, 50)}")`,
        };
      }
      return {
        pass: true,
        detail: `Paused and resumed at utterance #${pausedIndex + 1} ("${pausedText.slice(0, 40)}") and continued to #${pausedIndex + 2}`,
      };
    },
  },
  {
    id: 'ReadAloud-210',
    book: 'epub30-test-0304',
    initPage: installDeterministicSpeechStub,
    description:
      'Verifies Read Aloud advances continuously across multiple utterances until explicitly stopped by the user.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'The Read Aloud feature should continue until interrupted by the user');
      await waitForChapterFrameWithSelector(page, '#ReadAloud-210', 6000);
      await page.locator('#toc-toggle').click();
      await page.locator('#read-aloud-toggle').click();
      if (!(await waitForSpeechCount(page, 1))) {
        return { pass: false, detail: 'Read Aloud did not speak initial utterance' };
      }

      for (let step = 2; step <= 4; step += 1) {
        await page.evaluate(() => window.__daisySpeechStub.finishCurrent());
        const snap = await waitForSpeechCount(page, step, 4000);
        if (!snap) {
          return { pass: false, detail: `Read Aloud stopped advancing before utterance #${step}` };
        }
      }

      // Stop explicitly and confirm playback halts.
      await page.locator('#read-aloud-settings-toggle').click();
      await page.locator('#read-aloud-stop').waitFor({ state: 'visible', timeout: 4000 });
      await page.locator('#read-aloud-stop').click();
      const pressed = await page.locator('#read-aloud-toggle').getAttribute('aria-pressed');
      if (pressed !== 'false') {
        return { pass: false, detail: 'Read Aloud did not stop when user activated #read-aloud-stop' };
      }
      return {
        pass: true,
        detail: 'Read Aloud continued across 4 sequential utterances until stopped by the user',
      };
    },
  },
  {
    id: 'ReadAloud-310',
    book: 'epub30-test-0304',
    initPage: installDeterministicSpeechStub,
    description:
      'Verifies Read Aloud speaks Paragraph 1 before Paragraph 2 in #ReadAloud-310 despite CSS float visual order.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'All text should be read in the proper order');
      await waitForChapterFrameWithSelector(page, '#ReadAloud-310', 6000);
      await page.locator('#toc-toggle').click();

      await page.locator('#read-aloud-toggle').click();
      if (!(await waitForSpeechCount(page, 1))) {
        return { pass: false, detail: 'Read Aloud did not start' };
      }

      let found1 = -1;
      let found2 = -1;
      for (let i = 0; i < 60; i += 1) {
        const snap = await page.evaluate(() => window.__daisySpeechStub.getSnapshot());
        found1 = snap.utterances.findIndex((u) => u.text.includes('Paragraph 1:'));
        found2 = snap.utterances.findIndex((u) => u.text.includes('Paragraph 2:'));
        if (found1 !== -1 && found2 !== -1) break;
        const finished = await page.evaluate(() => window.__daisySpeechStub.finishCurrent());
        if (!finished) break;
        await new Promise((r) => setTimeout(r, 25));
      }

      if (found1 === -1 || found2 === -1 || found1 >= found2) {
        return {
          pass: false,
          detail: `Expected Read Aloud to speak Paragraph 1 before Paragraph 2, got indices (${found1}, ${found2})`,
        };
      }
      return {
        pass: true,
        detail: `Read Aloud spoke Paragraph 1 (utterance ${found1}) before Paragraph 2 (utterance ${found2})`,
      };
    },
  },
  {
    id: 'ReadAloud-350',
    book: 'epub30-test-0304',
    initPage: installDeterministicSpeechStub,
    description:
      'Verifies whether Read Aloud announces the image alt text ("Moby Dick with a sailor...") in #ReadAloud-350.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Image alternate text reading');
      await waitForChapterFrameWithSelector(page, '#ReadAloud-350', 6000);
      await page.locator('#toc-toggle').click();

      await page.locator('#read-aloud-toggle').click();
      if (!(await waitForSpeechCount(page, 1))) {
        return { pass: false, detail: 'Read Aloud did not start' };
      }

      // Advance through utterances in #ReadAloud-350 looking for the image alt text spoken BEFORE the eval text.
      let altSpoken = false;
      for (let i = 0; i < 60; i += 1) {
        const snap = await page.evaluate(() => window.__daisySpeechStub.getSnapshot());
        const last = snap.utterances[snap.utterances.length - 1]?.text ?? '';
        if (last.includes('Moby Dick with a sailor in his mouth') && !last.includes('alternate text should read')) {
          altSpoken = true;
          break;
        }
        if (last.includes('ReadAloud-400')) break;
        const finished = await page.evaluate(() => window.__daisySpeechStub.finishCurrent());
        if (!finished) break;
        await new Promise((r) => setTimeout(r, 25));
      }

      if (!altSpoken) {
        return {
          pass: false,
          detail: 'Read Aloud did not speak <img id="img267"> alt text as an utterance',
        };
      }
      return {
        pass: true,
        detail: 'Read Aloud announced #img267 alternate text',
      };
    },
  },
  {
    id: 'ReadAloud-400',
    book: 'epub30-test-0304',
    initPage: installDeterministicSpeechStub,
    description:
      'Verifies changing the Read Aloud voice selector updates SpeechSynthesisUtterance.voice.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Change Read Aloud reading voice');
      await waitForChapterFrameWithSelector(page, '#ReadAloud-400', 6000);
      await page.locator('#toc-toggle').click();

      await page.locator('#read-aloud-toggle').click();
      const initialSnap = await waitForSpeechCount(page, 1);
      if (!initialSnap) {
        return { pass: false, detail: 'Read Aloud did not start' };
      }
      await page.locator('#read-aloud-settings-toggle').waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('#read-aloud-settings-toggle').click();
      await page.locator('#read-aloud-voice').waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('#read-aloud-voice').selectOption('voice-fr-fr');

      const snap = await waitForSpeechCount(page, initialSnap.utterances.length + 1, 5000);
      if (!snap) {
        return { pass: false, detail: 'Read Aloud did not re-speak with selected voice' };
      }
      const voiceURI = snap.utterances[snap.utterances.length - 1]?.voiceURI;
      if (voiceURI !== 'voice-fr-fr') {
        return { pass: false, detail: `Expected voiceURI "voice-fr-fr", got "${voiceURI}"` };
      }
      return {
        pass: true,
        detail: `Selected Read Aloud voice applied to utterance (voiceURI="${voiceURI}")`,
      };
    },
  },
  {
    id: 'ReadAloud-410',
    book: 'epub30-test-0304',
    initPage: installDeterministicSpeechStub,
    description:
      'Verifies adjusting Read Aloud reading speed (increase and decrease) updates SpeechSynthesisUtterance.rate.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Change Read Aloud reading speed');
      await waitForChapterFrameWithSelector(page, '#ReadAloud-410', 6000);
      await page.locator('#toc-toggle').click();

      await page.locator('#read-aloud-toggle').click();
      const initialSnap = await waitForSpeechCount(page, 1);
      if (!initialSnap) {
        return { pass: false, detail: 'Read Aloud did not start' };
      }
      await page.locator('#read-aloud-settings-toggle').waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('#read-aloud-settings-toggle').click();
      await page.locator('#read-aloud-rate').waitFor({ state: 'visible', timeout: 5000 });

      await page.locator('#read-aloud-rate').selectOption('1.5');
      const fastSnap = await waitForSpeechCount(page, initialSnap.utterances.length + 1, 4000);
      const fastRate = fastSnap?.utterances[fastSnap.utterances.length - 1]?.rate;

      await page.locator('#read-aloud-rate').selectOption('0.75');
      const slowSnap = await waitForSpeechCount(page, (fastSnap?.utterances.length ?? 2) + 1, 4000);
      const slowRate = slowSnap?.utterances[slowSnap.utterances.length - 1]?.rate;

      if (fastRate !== 1.5 || slowRate !== 0.75) {
        return {
          pass: false,
          detail: `Expected rates 1.5 and 0.75, got fast=${fastRate}, slow=${slowRate}`,
        };
      }
      return {
        pass: true,
        detail: `Read Aloud speed updated cleanly (1.5x -> 0.75x)`,
      };
    },
  },
  {
    id: 'ReadAloud-510',
    book: 'epub30-test-0304',
    initPage: installDeterministicSpeechStub,
    description:
      'Verifies Read Aloud segments headings and paragraphs into separate utterances so headings do not run into body text.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Text to Speech handles punctuations and document structure appropriately');
      await waitForChapterFrameWithSelector(page, '#ReadAloud-510', 6000);
      await page.locator('#toc-toggle').click();

      await page.locator('#read-aloud-toggle').click();
      if (!(await waitForSpeechCount(page, 1))) {
        return { pass: false, detail: 'Read Aloud did not start' };
      }

      let headingUtterance = null;
      let bodyUtterance = null;
      for (let i = 0; i < 80; i += 1) {
        const snap = await page.evaluate(() => window.__daisySpeechStub.getSnapshot());
        const last = snap.utterances[snap.utterances.length - 1]?.text ?? '';
        if (last.includes('Text for testing read aloud')) headingUtterance = last;
        if (last.includes('The above heading should not have run into this text')) bodyUtterance = last;
        if (headingUtterance && bodyUtterance) break;
        const finished = await page.evaluate(() => window.__daisySpeechStub.finishCurrent());
        if (!finished) break;
        await new Promise((r) => setTimeout(r, 25));
      }

      if (!headingUtterance || !bodyUtterance) {
        return { pass: false, detail: 'Did not reach heading and body test utterances in #ReadAloud-510' };
      }
      if (headingUtterance === bodyUtterance) {
        return { pass: false, detail: 'Heading and following paragraph were merged into a single utterance' };
      }
      return {
        pass: true,
        detail: 'Heading and following paragraph were segmented into separate TTS utterances',
      };
    },
  },
  {
    id: 'ReadAloud-610',
    book: 'epub30-test-0304',
    initPage: installDeterministicSpeechStub,
    description:
      'Verifies Read Aloud visually highlights spoken text and moves the highlight as playback advances.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Text is emphasised as it is spoken by read aloud');
      await waitForChapterFrameWithSelector(page, '#ReadAloud-610', 6000);
      await page.locator('#toc-toggle').click();
      await page.locator('#read-aloud-toggle').click();
      if (!(await waitForSpeechCount(page, 1))) {
        return { pass: false, detail: 'Read Aloud did not start' };
      }

      const readHighlight = async () => {
        for (const frame of page.frames()) {
          if (!frame.url().startsWith('blob:')) continue;
          try {
            const info = await frame.evaluate(() => {
              const spans = [...document.querySelectorAll('[data-katha-read-aloud="true"]')];
              if (spans.length === 0) return null;
              const first = spans[0];
              const rect = first.getBoundingClientRect();
              const style = getComputedStyle(first);
              return {
                text: spans.map((el) => el.textContent ?? '').join('').replace(/\s+/g, ' ').trim(),
                width: Math.round(rect.width),
                height: Math.round(rect.height),
                bg: style.backgroundColor,
                outline: style.outlineStyle,
              };
            });
            if (info && info.width > 0 && info.height > 0) return info;
          } catch {
            // Frame may be navigating.
          }
        }
        return null;
      };

      const firstHighlight = await pollUntil(readHighlight, 4000);
      if (!firstHighlight) {
        return { pass: false, detail: 'No visual [data-katha-read-aloud="true"] highlight rendered for first utterance' };
      }

      await page.evaluate(() => window.__daisySpeechStub.finishCurrent());
      await waitForSpeechCount(page, 2, 4000);
      const nextHighlight = await pollUntil(async () => {
        const next = await readHighlight();
        if (next && next.text !== firstHighlight.text) return next;
        return null;
      }, 4000);

      if (!nextHighlight) {
        return {
          pass: false,
          detail: `Highlight did not advance from "${firstHighlight.text.slice(0, 40)}" on next utterance`,
        };
      }
      return {
        pass: true,
        detail: `Spoken highlight rendered (${firstHighlight.bg}) and moved ("${firstHighlight.text.slice(0, 30)}" -> "${nextHighlight.text.slice(0, 30)}")`,
      };
    },
  },

  // =========================================================================
  // epub30-test-0350: Extended Descriptions
  // =========================================================================
  {
    id: 'extdescription-010',
    book: 'epub30-test-0350',
    description:
      'Verifies <details> and <summary> below the image start collapsed, expand on activation to show the extended description, and collapse again.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Detection and utilization of details and summary elements');
      const frame = await waitForChapterFrameWithSelector(page, 'details > summary', 6000);
      if (!frame) {
        return { pass: false, detail: 'No <details><summary> found in epub30-test-0350' };
      }

      const initialOpen = await frame.evaluate(() => Boolean(document.querySelector('details')?.open));
      if (initialOpen) {
        return { pass: false, detail: '<details> was expanded by default instead of collapsed' };
      }
      await frame.locator('details > summary').first().click();
      const afterExpand = await frame.evaluate(() => {
        const d = document.querySelector('details');
        return { open: Boolean(d?.open), textLen: (d?.textContent ?? '').trim().length };
      });
      if (!afterExpand.open || afterExpand.textLen < 40) {
        return { pass: false, detail: `Expanding <details> failed: ${JSON.stringify(afterExpand)}` };
      }
      await frame.locator('details > summary').first().click();
      const afterCollapse = await frame.evaluate(() => Boolean(document.querySelector('details')?.open));
      if (afterCollapse) {
        return { pass: false, detail: '<details> did not collapse on second click' };
      }
      return {
        pass: true,
        detail: `<details>/<summary> expanded (${afterExpand.textLen} chars) and collapsed cleanly`,
      };
    },
  },
  {
    id: 'extdescription-020',
    book: 'epub30-test-0350',
    description:
      'Verifies activating "Follow for extended description" opens the separate extended description document and its backlink returns to the image.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Linking to a single extended description');
      const frame = await waitForChapterFrameWithSelector(page, '#extdescription-020', 6000);
      if (!frame) {
        return { pass: false, detail: 'Could not navigate to #extdescription-020' };
      }
      const extLink = frame.locator('a', { hasText: /Follow for extended description/i }).first();
      await extLink.click();

      const descFrame = await waitForChapterFrameWithSelector(page, '#Image3DetailsBackLink', 6000);
      if (!descFrame) {
        return { pass: false, detail: 'Extended description link did not open the separate description document' };
      }
      await descFrame.locator('#Image3DetailsBackLink').first().click();
      const returnedFrame = await waitForChapterFrameWithSelector(page, '#extdescription-020', 6000);
      if (!returnedFrame) {
        return { pass: false, detail: 'Backlink did not return to #extdescription-020' };
      }
      return {
        pass: true,
        detail: 'Followed extended description link to separate XHTML file and returned via backlink',
      };
    },
  },

  // =========================================================================
  // epub30-test-0360: MathML
  // =========================================================================
  {
    id: 'mathml-010',
    book: 'epub30-test-0360',
    description:
      'Verifies block MathML expression in #mathml-010 renders as a block with stacked fraction (<mfrac>) and lowered subscript (<msub>) geometry.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'MathML Block Test');
      const frame = await waitForChapterFrameWithSelector(page, '#mathml-010 math', 6000);
      if (!frame) {
        return { pass: false, detail: 'Could not locate <math> inside #mathml-010' };
      }
      const geom = await pollUntil(async () => {
        const g = await inspectMathMLFractionGeometry(frame, '#mathml-010 math').catch(() => null);
        return g && g.ok ? g : null;
      }, 5000);
      if (!geom || !geom.ok || geom.display !== 'block' || !geom.computedDisplay.includes('block')) {
        const last = geom ?? (await inspectMathMLFractionGeometry(frame, '#mathml-010 math').catch(() => null));
        return { pass: false, detail: `Block MathML layout check failed in #mathml-010: ${JSON.stringify(last)}` };
      }
      return {
        pass: true,
        detail: `Block MathML rendered (${geom.width.toFixed(1)}x${geom.height.toFixed(1)}px, display=${geom.display}, computedDisplay=${geom.computedDisplay}, stacked fraction & lowered subscript verified)`,
      };
    },
  },
  {
    id: 'mathml-020',
    book: 'epub30-test-0360',
    description:
      'Verifies inline MathML expression in #mathml-020 renders inline with stacked fraction (<mfrac>) and lowered subscript (<msub>) geometry.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'MathML Inline Test');
      const frame = await waitForChapterFrameWithSelector(page, '#mathml-020 math', 6000);
      if (!frame) {
        return { pass: false, detail: 'Could not locate <math> inside #mathml-020' };
      }
      const geom = await pollUntil(async () => {
        const g = await inspectMathMLFractionGeometry(frame, '#mathml-020 math').catch(() => null);
        return g && g.ok ? g : null;
      }, 5000);
      if (!geom || !geom.ok || geom.display === 'block' || geom.computedDisplay.includes('block')) {
        const last = geom ?? (await inspectMathMLFractionGeometry(frame, '#mathml-020 math').catch(() => null));
        return { pass: false, detail: `Inline MathML layout check failed in #mathml-020: ${JSON.stringify(last)}` };
      }
      return {
        pass: true,
        detail: `Inline MathML rendered (${geom.width.toFixed(1)}x${geom.height.toFixed(1)}px, display=${geom.display}, computedDisplay=${geom.computedDisplay}, stacked fraction & lowered subscript verified)`,
      };
    },
  },
  {
    id: 'math-image-030',
    book: 'epub30-test-0360',
    description:
      'Verifies block math image loads with alt text followed by a collapsed <details>/<summary> that reveals native MathML on expansion.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Math Image Block Test');
      const frame = await waitForChapterFrameWithSelector(page, '#math-image-030', 6000);
      if (!frame) {
        return { pass: false, detail: 'Could not navigate to #math-image-030' };
      }
      const before = await pollUntil(async () => {
        const b = await frame
          .evaluate(() => {
            const sec = document.querySelector('#math-image-030');
            const img = sec?.querySelector('img');
            const details = sec?.querySelector('details');
            return {
              alt: img?.getAttribute('alt') ?? '',
              naturalWidth: img?.naturalWidth ?? 0,
              hasDetails: Boolean(details),
              initiallyOpen: Boolean(details?.open),
            };
          })
          .catch(() => null);
        return b && b.alt && b.naturalWidth > 0 && b.hasDetails && !b.initiallyOpen ? b : null;
      }, 5000);
      if (!before) {
        return { pass: false, detail: 'Block math image or collapsed <details> not ready in #math-image-030' };
      }
      await frame.locator('#math-image-030 details > summary').first().click();
      const after = await pollUntil(async () => {
        const a = await frame
          .evaluate(() => {
            const details = document.querySelector('#math-image-030 details');
            const math = details?.querySelector('math');
            const rect = math ? math.getBoundingClientRect() : null;
            return { open: Boolean(details?.open), mathW: rect?.width ?? 0, mathH: rect?.height ?? 0 };
          })
          .catch(() => null);
        return a && a.open && a.mathW > 0 && a.mathH > 0 ? a : null;
      }, 5000);
      if (!after) {
        return { pass: false, detail: 'Expanded details did not reveal non-zero MathML in #math-image-030' };
      }
      return {
        pass: true,
        detail: `Math image loaded (width=${before.naturalWidth}, alt=${before.alt.length} chars) and <details> revealed MathML (${after.mathW.toFixed(1)}x${after.mathH.toFixed(1)}px)`,
      };
    },
  },
  {
    id: 'math-image-040',
    book: 'epub30-test-0360',
    description:
      'Verifies inline math image loads with alt text and commented-out MathML is not rendered visibly.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Math Image Inline Test');
      const frame = await waitForChapterFrameWithSelector(page, '#math-image-040 img', 6000);
      if (!frame) {
        return { pass: false, detail: 'Could not navigate to #math-image-040' };
      }
      const info = await frame.evaluate(() => {
        const sec = document.querySelector('#math-image-040');
        const img = sec?.querySelector('img');
        const text = sec?.textContent ?? '';
        return {
          alt: img?.getAttribute('alt') ?? '',
          naturalWidth: img?.naturalWidth ?? 0,
          hasMathElement: Boolean(sec?.querySelector('math')),
          leaksCommentedTag: text.includes('<math'),
        };
      });
      if (!info.alt || info.naturalWidth <= 0 || info.hasMathElement || info.leaksCommentedTag) {
        return { pass: false, detail: `Unexpected inline math image state: ${JSON.stringify(info)}` };
      }
      return {
        pass: true,
        detail: `Inline math image loaded (width=${info.naturalWidth}, alt=${info.alt.length} chars) with commented MathML hidden`,
      };
    },
  },

  // =========================================================================
  // epub30-test-0302: Additional Non-Visual Reading & Read Aloud checks
  // =========================================================================
  {
    id: 'reading-010',
    book: 'epub30-test-0302',
    description:
      'Verifies Read Aloud can be initiated from #reading-010 and continues across multiple sentences until stopped.',
    initPage: installDeterministicSpeechStub,
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Initiate "read from here"');
      const frame = await waitForChapterFrameWithSelector(page, '#reading-010', 6000);
      if (!frame) {
        return { pass: false, detail: 'Could not navigate to #reading-010' };
      }
      await page.locator('#read-aloud-toggle').click();
      const first = await waitForSpeechCount(page, 1, 6000);
      if (!first || first.utterances.length === 0) {
        return { pass: false, detail: 'Read Aloud did not start speaking from #reading-010' };
      }
      for (let i = 0; i < 4; i += 1) {
        await page.evaluate(() => window.__daisySpeechStub?.finishCurrent());
        await page.waitForTimeout(30);
      }
      const snap = await waitForSpeechCount(page, 4, 4000);
      if (!snap || snap.utterances.length < 4) {
        return {
          pass: false,
          detail: `Read Aloud did not continue across multiple utterances (got ${snap?.utterances.length ?? 0})`,
        };
      }
      const spokeSection = snap.utterances.some((u) =>
        /reading-010|Initiate "read from here"|Focus on the beginning of a paragraph/i.test(u.text),
      );
      if (!spokeSection) {
        return {
          pass: false,
          detail: `Read Aloud did not speak #reading-010 content (first="${snap.utterances[0].text.slice(0, 60)}")`,
        };
      }
      await page.locator('#read-aloud-stop').click();
      const afterStop = await page.evaluate(() => window.__daisySpeechStub?.getSnapshot());
      if (afterStop?.hasActive) {
        return { pass: false, detail: 'Read Aloud did not stop when interrupted by user' };
      }
      return {
        pass: true,
        detail: `Initiated Read Aloud on #reading-010, continued through ${snap.utterances.length} utterances, and stopped cleanly`,
      };
    },
  },
  {
    id: 'reading-110',
    book: 'epub30-test-0302',
    description:
      'Verifies stopping Read Aloud and restarting resumes from the last spoken location rather than resetting to the start of the chapter.',
    initPage: installDeterministicSpeechStub,
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Stop and resume reading');
      const frame = await waitForChapterFrameWithSelector(page, '#reading-110', 6000);
      if (!frame) {
        return { pass: false, detail: 'Could not navigate to #reading-110' };
      }
      await page.locator('#read-aloud-toggle').click();
      const first = await waitForSpeechCount(page, 1, 6000);
      if (!first) return { pass: false, detail: 'Read Aloud did not speak initial utterance' };

      // Advance two sentences so we are past the start of the section
      await page.evaluate(() => window.__daisySpeechStub?.finishCurrent());
      await waitForSpeechCount(page, 2, 4000);
      await page.evaluate(() => window.__daisySpeechStub?.finishCurrent());
      const third = await waitForSpeechCount(page, 3, 4000);
      if (!third || third.utterances.length < 3) {
        return { pass: false, detail: 'Read Aloud did not advance to third utterance' };
      }
      const beforeStopText = third.utterances[2].text;

      // Stop completely, then restart Read Aloud
      await page.locator('#read-aloud-stop').click();
      await page.waitForTimeout(150);
      await page.locator('#read-aloud-toggle').click();
      const resumed = await waitForSpeechCount(page, 4, 6000);
      if (!resumed || resumed.utterances.length < 4) {
        return { pass: false, detail: 'Read Aloud did not resume after Stop' };
      }
      const resumedText = resumed.utterances[3].text;
      if (resumedText !== beforeStopText) {
        return {
          pass: false,
          detail: `Expected resume at "${beforeStopText.slice(0, 45)}", got "${resumedText.slice(0, 45)}"`,
        };
      }
      return {
        pass: true,
        detail: `Stopped and resumed at the exact last spoken utterance ("${resumedText.slice(0, 50)}")`,
      };
    },
  },
  {
    id: 'reading-510',
    book: 'epub30-test-0302',
    description:
      'Verifies TTS segments the #reading-510 heading, paragraphs, and three list items into separate utterances in order.',
    initPage: installDeterministicSpeechStub,
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'TTS allows pause for headings');
      const frame = await waitForChapterFrameWithSelector(page, '#reading-510', 6000);
      if (!frame) {
        return { pass: false, detail: 'Could not navigate to #reading-510' };
      }
      await page.locator('#read-aloud-toggle').click();
      const first = await waitForSpeechCount(page, 1, 6000);
      if (!first) return { pass: false, detail: 'Read Aloud did not start' };
      const snap = await collectAllSpeechUtterances(page, 120);
      const texts = snap.utterances.map((u) => u.text.trim());
      const h3Idx = texts.findIndex((t) => t === 'Text for testing TTS');
      const p1Idx = texts.findIndex((t) => t.startsWith('The above heading should not have run into this text'));
      const p2Idx = texts.findIndex((t) => t.startsWith('This is a new paragraph.'));
      const li1Idx = texts.findIndex((t) => t === 'Red, green, blue');
      const li2Idx = texts.findIndex((t) => t === 'One, two, three');
      const li3Idx = texts.findIndex((t) => t === 'Alpha, bravo, charlie');
      const ordered =
        h3Idx !== -1 &&
        p1Idx > h3Idx &&
        p2Idx > p1Idx &&
        li1Idx > p2Idx &&
        li2Idx > li1Idx &&
        li3Idx > li2Idx;
      if (!ordered) {
        return {
          pass: false,
          detail: `Expected separate ordered utterances for h3/p/list items, got indices h3=${h3Idx}, p1=${p1Idx}, p2=${p2Idx}, li=[${li1Idx},${li2Idx},${li3Idx}] across ${texts.length} utterances`,
        };
      }
      return {
        pass: true,
        detail: `Segmented #reading-510 h3 (#${h3Idx}), paragraphs (#${p1Idx}, #${p2Idx}), and 3 list items (#${li1Idx}, #${li2Idx}, #${li3Idx}) into distinct utterances`,
      };
    },
  },

  // =========================================================================
  // epub30-test-0303: Additional Visual Adjustment checks
  // =========================================================================
  {
    id: 'visual-710',
    book: 'epub30-test-0303',
    description:
      'Verifies SVG image in #visual-710 enlarges cleanly in both width and height when reading font size is increased.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Enlarge SVG image');
      const frame = await waitForChapterFrameWithSelector(page, '#visual-710 img, #visual-710 svg', 6000);
      if (!frame) {
        return { pass: false, detail: 'Could not navigate to #visual-710 SVG image' };
      }
      const measure = () =>
        frame.evaluate(() => {
          const el = document.querySelector('#visual-710 img, #visual-710 svg');
          if (!el) return null;
          const rect = el.getBoundingClientRect();
          const zoom = Number.parseFloat(getComputedStyle(el).zoom || '1') || 1;
          return { width: rect.width, height: rect.height, zoom };
        });
      const before = await pollUntil(async () => {
        const m = await measure().catch(() => null);
        return m && m.width > 0 && m.height > 0 ? m : null;
      }, 5000);
      if (!before) {
        return { pass: false, detail: 'SVG image in #visual-710 did not render with non-zero size' };
      }
      await openReadingSettings(page);
      await page.locator('#typography-font-size-increase').click();
      await page.locator('#typography-font-size-increase').click();
      const after = await pollUntil(async () => {
        const m = await measure().catch(() => null);
        return m && m.width > before.width * 1.05 && m.height > before.height * 1.05 ? m : null;
      }, 5000);
      if (!after) {
        return {
          pass: false,
          detail: `SVG bounding box did not enlarge on font-size increase (before=${JSON.stringify(before)})`,
        };
      }
      return {
        pass: true,
        detail: `SVG enlarged cleanly (${before.width.toFixed(1)}x${before.height.toFixed(1)}px -> ${after.width.toFixed(1)}x${after.height.toFixed(1)}px)`,
      };
    },
  },

  // =========================================================================
  // epub30-test-0370: Advanced Read Aloud Tests
  // =========================================================================
  {
    id: 'AdvancedReadAloud-200',
    book: 'epub30-test-0370',
    description:
      'Verifies Read Aloud switches utterance language and voice automatically for inline de, fr, and it phrases and returns to English.',
    initPage: installDeterministicSpeechStub,
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Text to Speech Changes Languages Automatically');
      const frame = await waitForChapterFrameWithSelector(page, '#AdvancedReadAloud-200', 6000);
      if (!frame) {
        return { pass: false, detail: 'Could not navigate to #AdvancedReadAloud-200' };
      }
      await page.locator('#read-aloud-toggle').click();
      const first = await waitForSpeechCount(page, 1, 6000);
      if (!first) return { pass: false, detail: 'Read Aloud did not start' };
      const snap = await collectAllSpeechUtterances(page, 60);
      const deU = snap.utterances.find((u) => u.text.includes('Guten Morgen'));
      const frU = snap.utterances.find((u) => u.text.includes('Bonjour'));
      const itU = snap.utterances.find((u) => u.text.includes('Buongiorno'));
      const endU = snap.utterances.find((u) => u.text.includes('End of language change testing'));
      const ok =
        deU &&
        /^de\b/i.test(deU.lang) &&
        deU.voiceURI === 'voice-de-de' &&
        frU &&
        /^fr\b/i.test(frU.lang) &&
        frU.voiceURI === 'voice-fr-fr' &&
        itU &&
        /^it\b/i.test(itU.lang) &&
        itU.voiceURI === 'voice-it-it' &&
        endU &&
        endU.voiceURI === 'voice-en-us';
      if (!ok) {
        return {
          pass: false,
          detail: `Language switching mismatch: de=${JSON.stringify(deU)}, fr=${JSON.stringify(frU)}, it=${JSON.stringify(itU)}, end=${JSON.stringify(endU)}`,
        };
      }
      return {
        pass: true,
        detail: `Automatically switched TTS voices across de (${deU.voiceURI}), fr (${frU.voiceURI}), it (${itU.voiceURI}), and back to ${endU.voiceURI}`,
      };
    },
  },
  {
    id: 'AdvancedReadAloud-400',
    book: 'epub30-test-0370',
    description:
      'Verifies standalone #img267 image alternate text is spoken when #read-aloud-announce-images is enabled and skipped when unchecked.',
    initPage: installDeterministicSpeechStub,
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Image alternate text reading is optional');
      const frame = await waitForChapterFrameWithSelector(page, '#AdvancedReadAloud-400 #img267', 6000);
      if (!frame) {
        return { pass: false, detail: 'Could not navigate to #AdvancedReadAloud-400' };
      }
      const expectedAlt =
        'Moby Dick with a sailor in his mouth and several with harpoons hanging on him and their ship in the background';

      // Run 1: default enabled -> standalone image alt utterance is spoken (distinct from instructional prose)
      await page.locator('#read-aloud-toggle').click();
      await waitForSpeechCount(page, 1, 6000);
      const snapOn = await collectAllSpeechUtterances(page, 60);
      const spokeStandaloneAltOn = snapOn.utterances.some((u) => u.text.trim() === expectedAlt);
      if (!spokeStandaloneAltOn) {
        return { pass: false, detail: 'Did not emit standalone #img267 alt utterance when image descriptions were enabled' };
      }

      // Run 2: uncheck #read-aloud-announce-images, restart section, and verify standalone alt utterance is NOT spoken
      await page.locator('#read-aloud-stop').click().catch(() => {});
      await clickTocEntry(page, 'Image alternate text reading is optional');
      await page.locator('#read-aloud-toggle').click();
      await page.locator('#read-aloud-announce-images').waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('#read-aloud-announce-images').uncheck();
      await page.locator('#read-aloud-stop').click();
      const countBeforeOff = await page.evaluate(() => window.__daisySpeechStub.getSnapshot().utterances.length);
      await clickTocEntry(page, 'Image alternate text reading is optional');
      await page.locator('#read-aloud-toggle').click();
      await waitForSpeechCount(page, countBeforeOff + 1, 6000);
      const snapOff = await collectAllSpeechUtterances(page, 60);
      const offUtterances = snapOff.utterances.slice(countBeforeOff);
      const standaloneAltOff = offUtterances.some((u) => u.text.trim() === expectedAlt);
      if (standaloneAltOff) {
        return { pass: false, detail: 'Still spoke standalone image alt utterance after disabling image descriptions' };
      }
      return {
        pass: true,
        detail: 'Spoke standalone #img267 alt utterance when enabled and skipped it when #read-aloud-announce-images was unchecked',
      };
    },
  },
  {
    id: 'AdvancedReadAloud-600',
    book: 'epub30-test-0370',
    description:
      'Verifies the user can change the Read Aloud highlight color via #read-aloud-highlight-style and disable highlighting.',
    initPage: installDeterministicSpeechStub,
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'highlight colour can be changed');
      const frame = await waitForChapterFrameWithSelector(page, '#AdvancedReadAloud-600', 6000);
      if (!frame) {
        return { pass: false, detail: 'Could not navigate to #AdvancedReadAloud-600' };
      }
      await page.locator('#read-aloud-toggle').click();
      await waitForSpeechCount(page, 1, 6000);
      const readBg = () =>
        frame.evaluate(() => {
          const el = document.querySelector('[data-katha-read-aloud="true"]');
          return el ? getComputedStyle(el).backgroundColor : null;
        });
      const defaultBg = await pollUntil(() => readBg().catch(() => null), 5000);
      if (!defaultBg) {
        return { pass: false, detail: 'No active Read Aloud highlight found' };
      }
      await page.locator('#read-aloud-highlight-style').selectOption('blue');
      const blueBg = await pollUntil(async () => {
        const bg = await readBg().catch(() => null);
        return bg && bg !== defaultBg ? bg : null;
      }, 5000);
      if (!blueBg) {
        return { pass: false, detail: `Highlight background did not change from ${defaultBg} when selecting blue` };
      }
      await page.locator('#read-aloud-highlight-style').selectOption('none');
      const noneBg = await pollUntil(async () => {
        const bg = await readBg().catch(() => null);
        return bg === 'rgba(0, 0, 0, 0)' ? bg : null;
      }, 5000);
      if (!noneBg) {
        return { pass: false, detail: 'Selecting none did not disable visual highlight background' };
      }
      return {
        pass: true,
        detail: `Read Aloud highlight color changed (${defaultBg} -> ${blueBg} -> disabled ${noneBg})`,
      };
    },
  },
  {
    id: 'AdvancedReadAloud-800',
    book: 'epub30-test-0370',
    description:
      'Verifies Read Aloud speaks BOTH the block and inline MathML expressions in #AdvancedReadAloud-800 with equals sign and fraction.',
    initPage: installDeterministicSpeechStub,
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'MathML reading');
      const frame = await waitForChapterFrameWithSelector(page, '#AdvancedReadAloud-800 math', 6000);
      if (!frame) {
        return { pass: false, detail: 'Could not navigate to #AdvancedReadAloud-800 with <math>' };
      }
      await page.locator('#read-aloud-toggle').click();
      await waitForSpeechCount(page, 1, 6000);
      const snap = await collectAllSpeechUtterances(page, 120);
      const texts = snap.utterances.map((u) => u.text.trim());
      const beforeBlockIdx = texts.findIndex((t) => /Text before block math/i.test(t));
      const afterBlockIdx = texts.findIndex((t) => /Text after block math/i.test(t));
      const beforeInlineIdx = texts.findIndex((t) => /Text before inline math/i.test(t));
      const afterInlineIdx = texts.findIndex((t) => /Text after inline math/i.test(t));
      const isValidMath = (t) =>
        /y\s+minus\s+y\s+sub\s+1/i.test(t) &&
        /equals/i.test(t) &&
        /(StartFraction|fraction|over)/i.test(t);
      const blockSlice =
        beforeBlockIdx >= 0 && afterBlockIdx > beforeBlockIdx
          ? texts.slice(beforeBlockIdx + 1, afterBlockIdx)
          : [];
      const inlineSlice =
        beforeInlineIdx >= 0 && afterInlineIdx > beforeInlineIdx
          ? texts.slice(beforeInlineIdx + 1, afterInlineIdx)
          : [];
      const blockMath = blockSlice.find(isValidMath);
      const inlineMath = inlineSlice.find(isValidMath);
      if (!blockMath || !inlineMath) {
        return {
          pass: false,
          detail: `Expected both block and inline MathML utterances (block=${JSON.stringify(blockMath)}, inline=${JSON.stringify(inlineMath)})`,
        };
      }
      return {
        pass: true,
        detail: `Spoke both block ("${blockMath.slice(0, 45)}...") and inline ("${inlineMath.slice(0, 45)}...") MathML expressions`,
      };
    },
  },

  // =========================================================================
  // epub30-test-exp-01: Reading History Navigation Tests
  // =========================================================================
  {
    id: 'history-010',
    book: 'epub30-test-exp-01',
    description:
      'Verifies all four links in #history-010 (footnote, endnote, glossary, bibliography) traverse and return to #history-010.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Four single follow link and return tests');
      let frame = await waitForChapterFrameWithSelector(page, '#history-010', 6000);
      if (!frame) {
        return { pass: false, detail: 'Could not navigate to #history-010' };
      }

      // 1. Footnote pop-up + Escape return
      await frame.locator('#history-010 a[href="#fn1"]').first().click();
      await page.locator('#footnote-dialog').waitFor({ state: 'visible', timeout: 5000 });
      await page.keyboard.press('Escape');
      await page.locator('#footnote-dialog').waitFor({ state: 'hidden', timeout: 5000 });

      // 2. Endnote link (either footnote dialog or cross-doc navigation + #history-back)
      await frame.locator('#history-010 a[href*="endnotes.xhtml"]').first().click();
      const endnoteHandled = await pollUntil(async () => {
        if (await page.locator('#footnote-dialog').isVisible().catch(() => false)) {
          return 'dialog';
        }
        const enFrame = await waitForChapterFrameWithSelector(page, '#en1', 300);
        if (enFrame) return 'nav';
        return null;
      }, 6000);
      if (!endnoteHandled) {
        return { pass: false, detail: 'Endnote link neither opened pop-up nor navigated to #en1' };
      }
      if (endnoteHandled === 'dialog') {
        await page.keyboard.press('Escape');
        await page.locator('#footnote-dialog').waitFor({ state: 'hidden', timeout: 5000 });
      } else {
        await page.locator('#history-back').waitFor({ state: 'visible', timeout: 5000 });
        await page.locator('#history-back').click();
        frame = await waitForChapterFrameWithSelector(page, '#history-010', 6000);
        if (!frame) return { pass: false, detail: '#history-back did not return to #history-010 after endnote link' };
      }

      // 3. Glossary cross-document link + Go back
      await frame.locator('#history-010 a[href*="glossary.xhtml"]').first().click();
      const glossFrame = await waitForChapterFrameWithSelector(page, '#database', 6000);
      if (!glossFrame) {
        return { pass: false, detail: 'Glossary link did not navigate to #database' };
      }
      await page.locator('#history-back').waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('#history-back').click();
      frame = await waitForChapterFrameWithSelector(page, '#history-010', 6000);
      if (!frame) {
        return { pass: false, detail: '#history-back did not return to #history-010 after glossary link' };
      }

      // 4. Bibliography cross-document link + Go back
      await frame.locator('#history-010 a[href*="bibliography.xhtml"]').first().click();
      const bibFrame = await waitForChapterFrameWithSelector(page, '#book6', 6000);
      if (!bibFrame) {
        return { pass: false, detail: 'Bibliography link did not navigate to #book6' };
      }
      await page.locator('#history-back').waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('#history-back').click();
      frame = await waitForChapterFrameWithSelector(page, '#history-010', 6000);
      if (!frame) {
        return { pass: false, detail: '#history-back did not return to #history-010 after bibliography link' };
      }

      return {
        pass: true,
        detail: `All 4 links (footnote, endnote via ${endnoteHandled}, glossary, bibliography) traversed and returned to #history-010`,
      };
    },
  },
  {
    id: 'history-020',
    book: 'epub30-test-exp-01',
    description:
      'Verifies searching for "Apollo 13", jumping to the 2nd match in Sample Text, and returning directly to #history-020 via #history-back without reopening search.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Return after a search');
      const startFrame = await waitForChapterFrameWithSelector(page, '#history-020', 6000);
      if (!startFrame) {
        return { pass: false, detail: 'Could not navigate to #history-020' };
      }
      await page.locator('#search-toggle').click();
      await page.locator('#search-input').fill('Apollo 13');
      await page.locator('#search-submit').click();
      const results = page.locator('#search-results button');
      await results.first().waitFor({ state: 'visible', timeout: 6000 });
      const count = await results.count();
      if (count < 3) {
        return { pass: false, detail: `Expected >= 3 search matches for "Apollo 13", got ${count}` };
      }
      // Index 0 is in reading-history-navigation-tests.xhtml; index 2 is 2nd instance in sample-text.xhtml
      await results.nth(2).click();
      const sampleFrame = await waitForChapterFrameWithText(page, 'Apollo 13', 6000);
      if (!sampleFrame) {
        return { pass: false, detail: 'Search result jump did not navigate to Sample Text with "Apollo 13"' };
      }
      // Close search panel if still open so we can verify Go Back does not reopen it
      if (await page.locator('#search-panel').isVisible().catch(() => false)) {
        await page.locator('#search-toggle').click();
        await page.locator('#search-panel').waitFor({ state: 'hidden', timeout: 5000 });
      }
      await page.locator('#history-back').waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('#history-back').click();
      const backFrame = await waitForChapterFrameWithSelector(page, '#history-020', 6000);
      if (!backFrame) {
        return { pass: false, detail: '#history-back did not return to #history-020 after "Apollo 13" search jump' };
      }
      const searchReopened = await page.locator('#search-panel').isVisible().catch(() => false);
      if (searchReopened) {
        return { pass: false, detail: '#history-back reopened #search-panel instead of returning directly' };
      }
      return {
        pass: true,
        detail: `Searched "Apollo 13" (${count} matches), jumped to Sample Text, and returned directly to #history-020 via #history-back`,
      };
    },
  },
  {
    id: 'history-030',
    book: 'epub30-test-exp-01',
    description:
      'Verifies jumping to page 20 via Go to Page and returning directly to #history-030 via #history-back without reopening the page-list panel.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Return after go to page');
      const startFrame = await waitForChapterFrameWithSelector(page, '#history-030', 6000);
      if (!startFrame) {
        return { pass: false, detail: 'Could not navigate to #history-030' };
      }
      await ensureTocOpen(page);
      await page.locator('#toc-tab-pages').click();
      const page20Btn = page.locator('#page-list button', { hasText: /\b20$/ }).first();
      await page20Btn.waitFor({ state: 'visible', timeout: 5000 });
      await page20Btn.click();
      const page20Frame = await waitForChapterFrameWithSelector(page, '#pg20, [aria-label*="20"]', 6000);
      if (!page20Frame) {
        return { pass: false, detail: 'Go to Page 20 did not navigate to page 20' };
      }
      if (await page.locator('#toc-panel').isVisible().catch(() => false)) {
        await page.locator('#toc-toggle').click();
        await page.locator('#toc-panel').waitFor({ state: 'hidden', timeout: 5000 });
      }
      await page.locator('#history-back').waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('#history-back').click();
      const backFrame = await waitForChapterFrameWithSelector(page, '#history-030', 6000);
      if (!backFrame) {
        return { pass: false, detail: '#history-back did not return to #history-030 after Go-to-Page 20' };
      }
      const tocReopened = await page.locator('#toc-panel').isVisible().catch(() => false);
      if (tocReopened) {
        return { pass: false, detail: '#history-back reopened #toc-panel instead of returning directly' };
      }
      return {
        pass: true,
        detail: 'Jumped to page 20 via page-list and returned directly to #history-030 via #history-back',
      };
    },
  },
  {
    id: 'history-040',
    book: 'epub30-test-exp-01',
    description:
      'Verifies navigating via the nav TOC to Sample Text and returning directly to #history-040 via #history-back without reopening the TOC.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Using nav TOC to move and return');
      const startFrame = await waitForChapterFrameWithSelector(page, '#history-040', 6000);
      if (!startFrame) {
        return { pass: false, detail: 'Could not navigate to #history-040' };
      }
      const jumped = await clickTocEntry(page, 'Sample');
      if (!jumped) {
        return { pass: false, detail: 'Could not find Sample Text entry in nav TOC' };
      }
      const sampleFrame = await waitForChapterFrameWithText(page, 'Apollo 13', 6000);
      if (!sampleFrame) {
        return { pass: false, detail: 'TOC jump to Sample Text did not load sample-text.xhtml' };
      }
      if (await page.locator('#toc-panel').isVisible().catch(() => false)) {
        await page.locator('#toc-toggle').click();
        await page.locator('#toc-panel').waitFor({ state: 'hidden', timeout: 5000 });
      }
      await page.locator('#history-back').click();
      const backFrame = await waitForChapterFrameWithSelector(page, '#history-040', 6000);
      if (!backFrame) {
        return { pass: false, detail: '#history-back did not return to #history-040 after TOC jump to Sample Text' };
      }
      const tocReopened = await page.locator('#toc-panel').isVisible().catch(() => false);
      if (tocReopened) {
        return { pass: false, detail: '#history-back reopened #toc-panel instead of returning directly' };
      }
      return {
        pass: true,
        detail: 'Navigated via nav TOC to Sample Text and returned directly to #history-040 via #history-back',
      };
    },
  },
  {
    id: 'history-050',
    book: 'epub30-test-exp-01',
    description:
      'Verifies multi-step branching reading history (nav TOC -> Contents -> Index -> Frontmatter -> Back -> Introduction -> Back all the way to #history-050).',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Multiple items in the history');
      const startFrame = await waitForChapterFrameWithSelector(page, '#history-050', 6000);
      if (!startFrame) {
        return { pass: false, detail: 'Could not navigate to #history-050' };
      }
      // Step 1: Nav TOC -> in-spine Contents (short-toc.xhtml)
      await clickTocEntry(page, 'Contents');
      const contentsFrame = await waitForChapterFrameWithSelector(page, 'a[href*="index.xhtml"]', 6000);
      if (!contentsFrame) return { pass: false, detail: 'Step 1: could not open in-spine Contents with Index link' };

      // Step 2: Contents -> Index
      await contentsFrame.locator('a[href*="index.xhtml"]').first().click();
      const indexFrame = await waitForChapterFrameWithSelector(page, 'a[href*="front.xhtml"]', 6000);
      if (!indexFrame) return { pass: false, detail: 'Step 2: could not navigate from Contents to Index' };

      // Step 3: Index -> Frontmatter
      await indexFrame.locator('a[href*="front.xhtml"]').first().click();
      const frontFrame = await waitForChapterFrameWithSelector(page, '#p02', 6000);
      if (!frontFrame) return { pass: false, detail: 'Step 3: could not navigate from Index to Frontmatter (#p02)' };

      // Step 4: Go back -> Index, then activate link to Introduction
      await page.locator('#history-back').click();
      const backToIndex = await waitForChapterFrameWithSelector(page, 'a[href*="introduction.xhtml"]', 6000);
      if (!backToIndex) return { pass: false, detail: 'Step 4a: #history-back did not return from Frontmatter to Index' };
      await backToIndex.locator('a[href*="introduction.xhtml"]').first().click();
      const introFrame = await waitForChapterFrameWithSelector(page, '#p01', 6000);
      if (!introFrame) return { pass: false, detail: 'Step 4b: could not navigate from Index to Introduction (#p01)' };

      // Step 5: Unwind history stack all the way back (Introduction -> Index -> Contents -> #history-050)
      await page.locator('#history-back').click();
      const unwind1 = await waitForChapterFrameWithSelector(page, 'a[href*="introduction.xhtml"]', 6000);
      if (!unwind1) return { pass: false, detail: 'Step 5a: #history-back did not unwind from Introduction to Index' };

      await page.locator('#history-back').click();
      const unwind2 = await waitForChapterFrameWithSelector(page, 'a[href*="index.xhtml"]', 6000);
      if (!unwind2) return { pass: false, detail: 'Step 5b: #history-back did not unwind from Index to Contents' };

      await page.locator('#history-back').click();
      const unwind3 = await waitForChapterFrameWithSelector(page, '#history-050', 6000);
      if (!unwind3) return { pass: false, detail: 'Step 5c: #history-back did not unwind from Contents back to #history-050' };

      return {
        pass: true,
        detail: 'Traversed branching history (Contents -> Index -> Frontmatter -> Back -> Introduction) and unwound 3 steps back to #history-050',
      };
    },
  },

  // =========================================================================
  // epub30-test-exp-02: Read Aloud Experimental Tests
  // =========================================================================
  {
    id: 'Exp02-0010',
    book: 'epub30-test-exp-02',
    description:
      'Verifies Read Aloud selects matching language voices across supported languages (de, fr, it, zh-Hans, hi, ru) and returns to English.',
    async initPage(page) {
      await installDeterministicSpeechStub(page, [
        ...DEFAULT_STUB_VOICES,
        { voiceURI: 'voice-zh-cn', name: 'Chinese', lang: 'zh-CN', localService: true, default: false },
        { voiceURI: 'voice-hi-in', name: 'Hindi', lang: 'hi-IN', localService: true, default: false },
        { voiceURI: 'voice-ru-ru', name: 'Russian', lang: 'ru-RU', localService: true, default: false },
      ]);
    },
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Text is read in the correct language when the language is supported');
      const frame = await waitForChapterFrameWithSelector(page, '#Exp02-0010', 6000);
      if (!frame) return { pass: false, detail: 'Could not navigate to #Exp02-0010' };
      await page.locator('#read-aloud-toggle').click();
      await waitForSpeechCount(page, 1, 6000);
      const snap = await collectAllSpeechUtterances(page, 80);
      const checks = [
        { needle: 'Guten Morgen', expectedVoice: 'voice-de-de' },
        { needle: 'Bonjour', expectedVoice: 'voice-fr-fr' },
        { needle: 'Buongiorno', expectedVoice: 'voice-it-it' },
        { needle: '早上好', expectedVoice: 'voice-zh-cn' },
        { needle: 'सुप्रभात', expectedVoice: 'voice-hi-in' },
        { needle: 'Доброе утро', expectedVoice: 'voice-ru-ru' },
      ];
      for (const c of checks) {
        const u = snap.utterances.find((x) => x.text.includes(c.needle));
        if (!u || u.voiceURI !== c.expectedVoice) {
          return {
            pass: false,
            detail: `Expected voice ${c.expectedVoice} for "${c.needle}", got ${JSON.stringify(u)}`,
          };
        }
      }
      const afterEnd = snap.utterances.find((u) => u.text.includes('End of language testing'));
      if (!afterEnd || afterEnd.voiceURI !== 'voice-en-us') {
        return { pass: false, detail: `Did not return to English voice after phrases: ${JSON.stringify(afterEnd)}` };
      }
      return {
        pass: true,
        detail: 'Matched voices for all 6 inline languages (de, fr, it, zh, hi, ru) and returned to en-US',
      };
    },
  },
  {
    id: 'Exp02-0020',
    book: 'epub30-test-exp-02',
    description:
      'Verifies Read Aloud informs the user when no voice is available for an unsupported inline language, avoids forcing the English voice onto it, and continues reading.',
    async initPage(page) {
      // Only English voice installed -> all non-English languages are unsupported
      await installDeterministicSpeechStub(page, [
        { voiceURI: 'voice-en-us', name: 'English US', lang: 'en-US', localService: true, default: true },
      ]);
    },
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Handling of text in a language that is not supported');
      const frame = await waitForChapterFrameWithSelector(page, '#Exp02-0020', 6000);
      if (!frame) return { pass: false, detail: 'Could not navigate to #Exp02-0020' };
      await page.locator('#read-aloud-toggle').click();
      await waitForSpeechCount(page, 1, 6000);
      const snap = await collectAllSpeechUtterances(page, 120);
      const notice = snap.utterances.find((u) => /No voice available for (German|de)/i.test(u.text));
      const unsupportedSpoken = snap.utterances.find((u) => u.text.includes('Guten Morgen'));
      const continued = snap.utterances.find((u) => u.text.includes('End of language testing'));
      if (!notice) {
        return {
          pass: false,
          detail: 'Read Aloud did not inform the user that no voice is available for the unsupported language (de)',
        };
      }
      if (!unsupportedSpoken || unsupportedSpoken.voiceURI === 'voice-en-us' || !/^de\b/i.test(unsupportedSpoken.lang)) {
        return {
          pass: false,
          detail: `Unsupported-language utterance was skipped or forced to English voice: ${JSON.stringify(unsupportedSpoken)}`,
        };
      }
      if (!continued || continued.voiceURI !== 'voice-en-us') {
        return {
          pass: false,
          detail: `Read Aloud did not continue in English after unsupported languages: ${JSON.stringify(continued)}`,
        };
      }
      return {
        pass: true,
        detail: `Announced "${notice.text}", tagged de utterance with voiceURI=${unsupportedSpoken.voiceURI}, and continued cleanly in en-US`,
      };
    },
  },
  {
    id: 'Exp02-0030',
    book: 'epub30-test-exp-02',
    description:
      'Verifies image alternative text in #Exp02-0030 is spoken between "Text before/after the image" when enabled and skipped when #read-aloud-announce-images is unchecked.',
    initPage: installDeterministicSpeechStub,
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Image alternative text can be read or skipped');
      const frame = await waitForChapterFrameWithSelector(page, '#Exp02-0030 img', 6000);
      if (!frame) return { pass: false, detail: 'Could not navigate to #Exp02-0030' };
      const imgAlt = await frame.evaluate(
        () => document.querySelector('#Exp02-0030 img')?.getAttribute('alt')?.trim() ?? '',
      );
      if (!imgAlt) return { pass: false, detail: 'No image alt found in #Exp02-0030' };

      await page.locator('#read-aloud-toggle').click();
      await waitForSpeechCount(page, 1, 6000);
      const snapOn = await collectAllSpeechUtterances(page, 80);
      const onTexts = snapOn.utterances.map((u) => u.text.trim());
      const beforeOnIdx = onTexts.findIndex((t) => t === 'Text before the image.');
      const altOnIdx = onTexts.findIndex((t, i) => i > beforeOnIdx && t === imgAlt);
      const afterOnIdx = onTexts.findIndex((t, i) => i > altOnIdx && t === 'Text after the image.');
      if (beforeOnIdx === -1 || altOnIdx === -1 || afterOnIdx === -1) {
        return {
          pass: false,
          detail: `Expected Text before -> image alt -> Text after when enabled (before=${beforeOnIdx}, alt=${altOnIdx}, after=${afterOnIdx})`,
        };
      }

      await page.locator('#read-aloud-stop').click().catch(() => {});
      await clickTocEntry(page, 'Image alternative text can be read or skipped');
      await page.locator('#read-aloud-toggle').click();
      await page.locator('#read-aloud-announce-images').waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('#read-aloud-announce-images').uncheck();
      await page.locator('#read-aloud-stop').click();
      const countBefore = await page.evaluate(() => window.__daisySpeechStub.getSnapshot().utterances.length);
      await clickTocEntry(page, 'Image alternative text can be read or skipped');
      await page.locator('#read-aloud-toggle').click();
      await waitForSpeechCount(page, countBefore + 1, 6000);
      const snapOff = await collectAllSpeechUtterances(page, 80);
      const offTexts = snapOff.utterances.slice(countBefore).map((u) => u.text.trim());
      const beforeOffIdx = offTexts.findIndex((t) => t === 'Text before the image.');
      const afterOffIdx = offTexts.findIndex((t, i) => i > beforeOffIdx && t === 'Text after the image.');
      const spokeOff = offTexts.some((t) => t === imgAlt);
      if (beforeOffIdx === -1 || afterOffIdx === -1 || spokeOff) {
        return {
          pass: false,
          detail: `Expected Text before -> Text after without image alt when disabled (before=${beforeOffIdx}, after=${afterOffIdx}, spokeOff=${spokeOff})`,
        };
      }
      return {
        pass: true,
        detail: `Verified image alt ("${imgAlt.slice(0, 40)}...") spoken between before/after paragraphs when enabled and skipped when disabled`,
      };
    },
  },
  {
    id: 'Exp02-0040',
    book: 'epub30-test-exp-02',
    description:
      'Verifies Read Aloud speaks BOTH the display standard-deviation MathML and inline golden-ratio MathML in #Exp02-0040 with mathematical structure.',
    initPage: installDeterministicSpeechStub,
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'MathML expressions are read correctly');
      const frame = await waitForChapterFrameWithSelector(page, '#Exp02-0040 math', 6000);
      if (!frame) return { pass: false, detail: 'Could not navigate to #Exp02-0040 with <math>' };
      await page.locator('#read-aloud-toggle').click();
      await waitForSpeechCount(page, 1, 6000);
      const snap = await collectAllSpeechUtterances(page, 120);
      const texts = snap.utterances.map((u) => u.text.trim());
      const beforeDisplayIdx = texts.findIndex((t) => /Text before display math/i.test(t));
      const afterDisplayIdx = texts.findIndex((t) => /Text after display math/i.test(t));
      const beforeInlineIdx = texts.findIndex((t) => /Text before inline math/i.test(t));
      const afterInlineIdx = texts.findIndex((t) => /Text after inline math/i.test(t));

      const displaySlice =
        beforeDisplayIdx >= 0 && afterDisplayIdx > beforeDisplayIdx
          ? texts.slice(beforeDisplayIdx + 1, afterDisplayIdx)
          : [];
      const inlineSlice =
        beforeInlineIdx >= 0 && afterInlineIdx > beforeInlineIdx
          ? texts.slice(beforeInlineIdx + 1, afterInlineIdx)
          : [];

      const displayMath = displaySlice.find(
        (t) =>
          /sigma/i.test(t) &&
          /equals/i.test(t) &&
          /square root/i.test(t) &&
          /fraction/i.test(t) &&
          /sum/i.test(t) &&
          /squared/i.test(t),
      );
      const inlineMath = inlineSlice.find(
        (t) => /phi/i.test(t) && /equals/i.test(t) && /fraction/i.test(t) && /square root of 5/i.test(t) && /over 2/i.test(t),
      );
      if (!displayMath || !inlineMath) {
        return {
          pass: false,
          detail: `Missing structured MathML speech (display=${JSON.stringify(displaySlice)}, inline=${JSON.stringify(inlineSlice)})`,
        };
      }
      return {
        pass: true,
        detail: `Spoke display ("${displayMath.slice(0, 55)}...") and inline ("${inlineMath.slice(0, 45)}...") MathML with full structure`,
      };
    },
  },

  // =========================================================================
  // epub30-test-0320: Media Overlays Playback & Navigation Tests
  // =========================================================================
  {
    id: 'MOA-BASIC-010',
    book: 'epub30-test-0320',
    description:
      'Verifies Media Overlays availability is announced in #status-region on open, playback highlights the SMIL target, and playback can be paused.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      const statusText = await pollUntil(async () => {
        const txt = ((await page.locator('#status-region').textContent().catch(() => '')) ?? '').trim();
        return /media overlays available/i.test(txt) ? txt : null;
      }, 4000);
      if (!statusText) {
        const actual = ((await page.locator('#status-region').textContent().catch(() => '')) ?? '').trim();
        return {
          pass: false,
          detail: `Expected #status-region to announce Media Overlays availability, got "${actual}"`,
        };
      }
      await clickTocEntry(page, 'Media Overlays Playback');
      const frame = await waitForChapterFrameWithSelector(page, '#MOA-BASIC-010', 6000);
      if (!frame) return { pass: false, detail: 'Could not navigate to #MOA-BASIC-010' };
      await page.locator('#read-aloud-toggle').click();
      const hit = await waitForMediaOverlayHighlight(page, 8000);
      if (!hit || !hit.hasMoClass) {
        return { pass: false, detail: 'Media Overlay playback did not highlight any SMIL target element' };
      }
      await page.locator('#read-aloud-toggle').click();
      const pausedState = await page.locator('#read-aloud-toggle').getAttribute('aria-pressed');
      if (pausedState !== 'mixed') {
        return { pass: false, detail: `Expected aria-pressed="mixed" after pausing, got "${pausedState}"` };
      }
      return {
        pass: true,
        detail: `Announced "${statusText.slice(0, 60)}", highlighted #${hit.id ?? hit.tag}, and paused cleanly`,
      };
    },
  },
  {
    id: 'MOA-BASIC-020',
    book: 'epub30-test-0320',
    description:
      'Verifies pausing and resuming Media Overlay playback resumes at the exact same SMIL element ID without closing the book.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Pause and resume from the same position');
      await waitForChapterFrameWithSelector(page, '#MOA-BASIC-020', 6000);
      await page.locator('#read-aloud-toggle').click();
      const first = await waitForMediaOverlayHighlight(page, 8000);
      if (!first) return { pass: false, detail: 'Media Overlay did not highlight on start' };

      await page.locator('#read-aloud-next').click();
      const beforePause = await waitForMediaOverlayHighlightChange(page, first.id, first.text, 8000);
      if (!beforePause || !beforePause.id) {
        return { pass: false, detail: 'Could not advance to a distinct phrase before pausing' };
      }

      // Pause
      await page.locator('#read-aloud-toggle').click();
      const pausedState = await page.locator('#read-aloud-toggle').getAttribute('aria-pressed');
      if (pausedState !== 'mixed') {
        return { pass: false, detail: `Expected aria-pressed="mixed" when paused, got "${pausedState}"` };
      }
      await page.waitForTimeout(200);

      // Resume
      await page.locator('#read-aloud-toggle').click();
      const resumedState = await page.locator('#read-aloud-toggle').getAttribute('aria-pressed');
      const resumedHit = await waitForMediaOverlayHighlight(page, 8000);
      if (resumedState !== 'true' || !resumedHit || resumedHit.id !== beforePause.id) {
        return {
          pass: false,
          detail: `Expected resume at #${beforePause.id}, got state="${resumedState}" hit=#${resumedHit?.id ?? 'none'}`,
        };
      }
      return {
        pass: true,
        detail: `Paused (aria-pressed="mixed") and resumed Media Overlay at exact phrase #${resumedHit.id}`,
      };
    },
  },
  {
    id: 'MOA-BASIC-030',
    book: 'epub30-test-0320',
    description:
      'Verifies pausing, closing the book to the library, and reopening restores playback at the exact last SMIL element ID.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Resume playback from last position on opening a book');
      await waitForChapterFrameWithSelector(page, '#MOA-BASIC-030', 6000);
      await page.locator('#read-aloud-toggle').click();
      const first = await waitForMediaOverlayHighlight(page, 8000);
      if (!first) return { pass: false, detail: 'Media Overlay did not start before closing' };
      await page.locator('#read-aloud-next').click();
      const second = await waitForMediaOverlayHighlightChange(page, first.id, first.text, 8000);
      const savedId = second?.id;
      if (!savedId) {
        return { pass: false, detail: 'Did not advance to a distinct SMIL element before closing' };
      }

      // Pause before closing as specified by criterion
      await page.locator('#read-aloud-toggle').click();
      await page.locator('#back-to-library').click();
      await page.locator('#library-view').waitFor({ state: 'visible', timeout: 6000 });
      await page.locator('#book-list button').first().click();
      const reopened = await waitForReaderSettled(page, 8000);
      if (!reopened || reopened.kind !== 'frame') {
        return { pass: false, detail: 'Failed to reopen Media Overlay book from library' };
      }
      await page.locator('#read-aloud-toggle').click();
      const restored = await waitForMediaOverlayHighlight(page, 8000);
      if (!restored || restored.id !== savedId) {
        return {
          pass: false,
          detail: `Expected Media Overlay to resume at saved #${savedId}, got #${restored?.id ?? 'none'}`,
        };
      }
      return {
        pass: true,
        detail: `Closed and reopened book; resumed Media Overlay at exact saved phrase #${restored.id}`,
      };
    },
  },
  {
    id: 'MOA-NAV-010',
    book: 'epub30-test-0320',
    description:
      'Verifies Next/Previous Phrase controls step through paragraph 1, sentence 1, and individual word-level SMIL spans in #MOA-NAV-010.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Section Navigation - Previous/Next Phrase');
      await waitForChapterFrameWithSelector(page, '#MOA-NAV-010', 6000);
      await page.locator('#read-aloud-toggle').click();
      let current = await waitForMediaOverlayHighlight(page, 8000);
      if (!current) return { pass: false, detail: 'Initial Media Overlay highlight did not appear' };

      const visited = [current.id];
      for (let i = 0; i < 15; i += 1) {
        if (current.id === 'MOA-NAV-010-6') break;
        await page.locator('#read-aloud-next').click();
        const next = await waitForMediaOverlayHighlightChange(page, current.id, current.text, 5000);
        if (!next) break;
        current = next;
        visited.push(current.id);
      }

      const sawParagraph1 = visited.includes('MOA-NAV-010-3');
      const sawSentence1 = visited.includes('MOA-NAV-010-4');
      const sawWord1 = visited.includes('MOA-NAV-010-5');
      const sawWord2 = visited.includes('MOA-NAV-010-6');
      if (!sawParagraph1 || !sawSentence1 || !sawWord1 || !sawWord2) {
        return {
          pass: false,
          detail: `Did not step through paragraph/sentence/word SMIL spans (visited=${JSON.stringify(visited)})`,
        };
      }

      await page.locator('#read-aloud-prev').click();
      const prev = await waitForMediaOverlayHighlightChange(page, current.id, current.text, 5000);
      if (!prev || prev.id !== 'MOA-NAV-010-5') {
        return {
          pass: false,
          detail: `Expected Previous Phrase from #MOA-NAV-010-6 to return to #MOA-NAV-010-5, got #${prev?.id ?? 'none'}`,
        };
      }

      return {
        pass: true,
        detail: `Stepped through paragraph (#MOA-NAV-010-3), sentence (#MOA-NAV-010-4), word spans (#MOA-NAV-010-5 -> #MOA-NAV-010-6), and back to #${prev.id}`,
      };
    },
  },
  {
    id: 'MOA-NAV-020',
    book: 'epub30-test-0320',
    description:
      'Verifies moving to the previous section from #MOA-NAV-020 starts Media Overlay playback at #MOA-NAV-010.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Navigate to previous section');
      const frame = await waitForChapterFrameWithSelector(page, '#MOA-NAV-020', 6000);
      if (!frame) return { pass: false, detail: 'Could not navigate to #MOA-NAV-020' };
      await page.locator('#read-aloud-toggle').click();
      const before = await waitForMediaOverlayHighlight(page, 8000);
      if (!before) return { pass: false, detail: 'Media Overlay did not start on #MOA-NAV-020' };

      // Use Alt+[ (Alt+BracketLeft — Katha's previous heading/section shortcut) to move from MOA-NAV-020 to MOA-NAV-010
      await page.locator('#reader-viewport').focus();
      await page.keyboard.press('Alt+BracketLeft');
      const after = await pollUntil(async () => {
        const hit = await waitForMediaOverlayHighlight(page, 1000);
        if (!hit?.id) return null;
        const inTarget = await frame
          .evaluate((id) => {
            const el = document.getElementById(id);
            const sec = document.getElementById('MOA-NAV-010');
            return Boolean(el && sec && sec.contains(el));
          }, hit.id)
          .catch(() => false);
        return inTarget ? hit : null;
      }, 6000);
      if (!after) {
        const current = await waitForMediaOverlayHighlight(page, 1000);
        return {
          pass: false,
          detail: `Expected MO highlight inside #MOA-NAV-010 after previous-section command, got #${current?.id ?? 'none'}`,
        };
      }
      return {
        pass: true,
        detail: `Previous-section navigation moved Media Overlay into #MOA-NAV-010 (#${after.id})`,
      };
    },
  },
  {
    id: 'MOA-NAV-030',
    book: 'epub30-test-0320',
    description:
      'Verifies moving to the next section from #MOA-NAV-030 starts Media Overlay playback at #MOA-NAV-040.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Navigate to next section');
      const frame = await waitForChapterFrameWithSelector(page, '#MOA-NAV-030', 6000);
      if (!frame) return { pass: false, detail: 'Could not navigate to #MOA-NAV-030' };
      await page.locator('#read-aloud-toggle').click();
      const before = await waitForMediaOverlayHighlight(page, 8000);
      if (!before) return { pass: false, detail: 'Media Overlay did not start on #MOA-NAV-030' };

      // Use Alt+] (Alt+BracketRight — Katha's next heading/section shortcut) to move from MOA-NAV-030 to MOA-NAV-040
      await page.locator('#reader-viewport').focus();
      await page.keyboard.press('Alt+BracketRight');
      const after = await pollUntil(async () => {
        const hit = await waitForMediaOverlayHighlight(page, 1000);
        if (!hit?.id) return null;
        const inTarget = await frame
          .evaluate((id) => {
            const el = document.getElementById(id);
            const sec = document.getElementById('MOA-NAV-040');
            return Boolean(el && sec && sec.contains(el));
          }, hit.id)
          .catch(() => false);
        return inTarget ? hit : null;
      }, 6000);
      if (!after) {
        const current = await waitForMediaOverlayHighlight(page, 1000);
        return {
          pass: false,
          detail: `Expected MO highlight inside #MOA-NAV-040 after next-section command, got #${current?.id ?? 'none'}`,
        };
      }
      return {
        pass: true,
        detail: `Next-section navigation moved Media Overlay into #MOA-NAV-040 (#${after.id})`,
      };
    },
  },
  {
    id: 'MOA-NAV-040',
    book: 'epub30-test-0320',
    description:
      'Verifies navigating to page 3 via the page list starts Media Overlay playback at page 3 (#page3).',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Navigate with pagelist');
      await waitForChapterFrameWithSelector(page, '#MOA-NAV-040', 6000);
      await page.locator('#read-aloud-toggle').click();
      const before = await waitForMediaOverlayHighlight(page, 8000);
      if (!before) return { pass: false, detail: 'Media Overlay did not start before page-list jump' };

      await ensureTocOpen(page);
      await page.locator('#toc-tab-pages').click();
      const page3Btn = page.locator('#page-list button', { hasText: /\b3$/ }).first();
      await page3Btn.waitFor({ state: 'visible', timeout: 5000 });
      await page3Btn.click();
      const destFrame = await waitForChapterFrameWithSelector(page, '#page3', 6000);
      if (!destFrame) return { pass: false, detail: 'Page-list jump to page 3 did not load #page3' };

      const after = await pollUntil(async () => {
        const hit = await waitForMediaOverlayHighlight(page, 1000);
        if (!hit?.id) return null;
        const atOrAfterPage3 = await destFrame
          .evaluate((id) => {
            const p3 = document.getElementById('page3');
            const el = document.getElementById(id);
            if (!p3 || !el) return false;
            if (el === p3) return true;
            const pos = p3.compareDocumentPosition(el);
            return Boolean(pos & Node.DOCUMENT_POSITION_FOLLOWING);
          }, hit.id)
          .catch(() => false);
        return atOrAfterPage3 ? hit : null;
      }, 6000);
      if (!after) {
        const current = await waitForMediaOverlayHighlight(page, 1000);
        return {
          pass: false,
          detail: `Expected Media Overlay highlight at or immediately after #page3, got #${current?.id ?? 'none'}`,
        };
      }
      return {
        pass: true,
        detail: `Jumped via page-list to page 3 and synchronized Media Overlay at #${after.id}`,
      };
    },
  },
  {
    id: 'MOA-NAV-050',
    book: 'epub30-test-0320',
    description:
      'Verifies moving to the next reflowed page in paginated mode during Media Overlay playback advances foliate-paginator.page (or section) and highlights content inside the visible destination viewport.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await selectReadingLayout(page, 'paginated');
      await clickTocEntry(page, 'Move to next page');
      await waitForChapterFrameWithSelector(page, '#MOA-NAV-050', 6000);
      await page.locator('#read-aloud-toggle').click();
      const before = await waitForMediaOverlayHighlight(page, 8000);
      if (!before) return { pass: false, detail: 'Media Overlay did not start in paginated mode' };

      // Allow foliate-paginator's 100ms post-relocate lock to clear before clicking next page.
      await page.waitForTimeout(150);
      const beforePage = await getPaginatedPageState(page);
      await page.locator('#next-section').click();

      const matched = await pollUntil(async () => {
        const nowPage = await getPaginatedPageState(page);
        if (!didPaginatedPositionAdvance(beforePage, nowPage, 'forward')) return null;
        const hit = await getMediaOverlayHighlightWithGeometry(page);
        if (!hit) return null;
        const changed = (hit.id && hit.id !== before.id) || (hit.text && hit.text !== before.text);
        if (!changed) return null;
        if (!isHighlightInVisiblePageViewport(hit, nowPage)) return null;
        return { hit, nowPage };
      }, 6000);

      if (!matched) {
        const finalPage = await getPaginatedPageState(page);
        const finalHit = await getMediaOverlayHighlightWithGeometry(page);
        const inViewport = finalHit ? isHighlightInVisiblePageViewport(finalHit, finalPage) : false;
        return {
          pass: false,
          detail:
            `Next page in paginated mode did not advance page and sync Media Overlay highlight to destination viewport ` +
            `(beforePage=${JSON.stringify({ sec: beforePage.sec, pageNum: beforePage.pageNum, totalPages: beforePage.totalPages })}, ` +
            `finalPage=${JSON.stringify({ sec: finalPage.sec, pageNum: finalPage.pageNum, totalPages: finalPage.totalPages })}, ` +
            `before=#${before.id ?? 'none'}, final=#${finalHit?.id ?? 'none'}, inViewport=${inViewport})`,
        };
      }
      return {
        pass: true,
        detail:
          `Next page in paginated mode advanced page (${beforePage.sec} p.${beforePage.pageNum} -> ${matched.nowPage.sec} p.${matched.nowPage.pageNum}) ` +
          `and moved Media Overlay highlight into destination viewport (#${before.id} -> #${matched.hit.id})`,
      };
    },
  },
  {
    id: 'MOA-NAV-060',
    book: 'epub30-test-0320',
    description:
      'Verifies moving to the previous reflowed page in paginated mode during Media Overlay playback decreases foliate-paginator.page (or section) and highlights content inside the visible destination viewport.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await selectReadingLayout(page, 'paginated');
      await clickTocEntry(page, 'Move to previous page');
      await waitForChapterFrameWithSelector(page, '#MOA-NAV-060', 6000);
      await page.locator('#read-aloud-toggle').click();
      const before = await waitForMediaOverlayHighlight(page, 8000);
      if (!before) return { pass: false, detail: 'Media Overlay did not start in paginated mode' };

      // Allow foliate-paginator's 100ms post-relocate lock to clear before clicking previous page.
      await page.waitForTimeout(150);
      const beforePage = await getPaginatedPageState(page);
      await page.locator('#prev-section').click();

      const matched = await pollUntil(async () => {
        const nowPage = await getPaginatedPageState(page);
        if (!didPaginatedPositionAdvance(beforePage, nowPage, 'backward')) return null;
        const hit = await getMediaOverlayHighlightWithGeometry(page);
        if (!hit) return null;
        const changed = (hit.id && hit.id !== before.id) || (hit.text && hit.text !== before.text);
        if (!changed) return null;
        if (!isHighlightInVisiblePageViewport(hit, nowPage)) return null;
        return { hit, nowPage };
      }, 6000);

      if (!matched) {
        const finalPage = await getPaginatedPageState(page);
        const finalHit = await getMediaOverlayHighlightWithGeometry(page);
        const inViewport = finalHit ? isHighlightInVisiblePageViewport(finalHit, finalPage) : false;
        return {
          pass: false,
          detail:
            `Previous page in paginated mode did not move backward and sync Media Overlay highlight to destination viewport ` +
            `(beforePage=${JSON.stringify({ sec: beforePage.sec, pageNum: beforePage.pageNum, totalPages: beforePage.totalPages })}, ` +
            `finalPage=${JSON.stringify({ sec: finalPage.sec, pageNum: finalPage.pageNum, totalPages: finalPage.totalPages })}, ` +
            `before=#${before.id ?? 'none'}, final=#${finalHit?.id ?? 'none'}, inViewport=${inViewport})`,
        };
      }
      return {
        pass: true,
        detail:
          `Previous page in paginated mode moved backward (${beforePage.sec} p.${beforePage.pageNum} -> ${matched.nowPage.sec} p.${matched.nowPage.pageNum}) ` +
          `and moved Media Overlay highlight into destination viewport (#${before.id} -> #${matched.hit.id})`,
      };
    },
  },
  {
    id: 'MOA-NAV-070',
    book: 'epub30-test-0320',
    description:
      'Verifies moving from #MOA-NAV-070 to #MOA-NAV-080 during Media Overlay playback synchronizes the visible highlight to #MOA-NAV-080.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Text and media overlay synchronization');
      const frame = await waitForChapterFrameWithSelector(page, '#MOA-NAV-070', 6000);
      if (!frame) return { pass: false, detail: 'Could not navigate to #MOA-NAV-070' };
      await page.locator('#read-aloud-toggle').click();
      const first = await waitForMediaOverlayHighlight(page, 8000);
      if (!first) return { pass: false, detail: 'Media Overlay did not start on #MOA-NAV-070' };

      // Step 1: Move to next section titled "[FUNDAMENTAL] MOA-NAV-080 Set and navigate to bookmarks" using Alt+]
      await page.locator('#reader-viewport').focus();
      await page.keyboard.press('Alt+BracketRight');
      const synced = await pollUntil(async () => {
        const hit = await waitForMediaOverlayHighlight(page, 1000);
        if (!hit?.id || !hit.bg || hit.bg === 'rgba(0, 0, 0, 0)') return null;
        const inTarget = await frame
          .evaluate((id) => {
            const el = document.getElementById(id);
            const sec = document.getElementById('MOA-NAV-080');
            return Boolean(el && sec && sec.contains(el));
          }, hit.id)
          .catch(() => false);
        return inTarget ? hit : null;
      }, 6000);
      if (!synced) {
        const current = await waitForMediaOverlayHighlight(page, 1000);
        return {
          pass: false,
          detail: `Expected visible MO highlight inside #MOA-NAV-080, got ${JSON.stringify(current)}`,
        };
      }
      // Step 2: Stop playback
      await page.locator('#read-aloud-stop').click();
      return {
        pass: true,
        detail: `Moved to #MOA-NAV-080 with synchronized highlight #${synced.id} (${synced.bg}, "${synced.text.slice(0, 40)}")`,
      };
    },
  },
  {
    id: 'MOA-NAV-080',
    book: 'epub30-test-0320',
    description:
      'Verifies setting a bookmark during Media Overlay playback on #MOA-NAV-080, navigating away to Basic Tests, and returning via Bookmarks resumes MO inside #MOA-NAV-080.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Set and navigate to bookmarks');
      const frame = await waitForChapterFrameWithSelector(page, '#MOA-NAV-080', 6000);
      if (!frame) return { pass: false, detail: 'Could not navigate to #MOA-NAV-080' };

      // Start MO first, then set bookmark while MO is playing (per criterion)
      await page.locator('#read-aloud-toggle').click();
      const playing = await waitForMediaOverlayHighlight(page, 8000);
      if (!playing) return { pass: false, detail: 'Media Overlay did not start on #MOA-NAV-080' };

      await page.locator('#bookmark-toggle').click();
      await pollUntil(
        async () => (await page.locator('#bookmark-toggle').getAttribute('aria-pressed')) === 'true',
        5000,
      );

      // Navigate away to Basic Tests via TOC
      await clickTocEntry(page, 'Basic Tests');
      await waitForChapterFrameWithSelector(page, '#MOA-BASIC-010', 6000);

      // Jump back via Bookmarks panel
      await openNotesTab(page, 'bookmarks');
      await page.locator('#bookmarks-list button').first().click();
      const returnedFrame = await waitForChapterFrameWithSelector(page, '#MOA-NAV-080', 6000);
      if (!returnedFrame) return { pass: false, detail: 'Bookmark jump did not return to #MOA-NAV-080' };

      const after = await pollUntil(async () => {
        const hit = await waitForMediaOverlayHighlight(page, 1000);
        if (!hit?.id) return null;
        const inTarget = await returnedFrame
          .evaluate((id) => {
            const el = document.getElementById(id);
            const sec = document.getElementById('MOA-NAV-080');
            return Boolean(el && sec && sec.contains(el));
          }, hit.id)
          .catch(() => false);
        return inTarget ? hit : null;
      }, 6000);
      if (!after) {
        const current = await waitForMediaOverlayHighlight(page, 1000);
        return {
          pass: false,
          detail: `Expected Media Overlay to resume inside #MOA-NAV-080 after bookmark jump, got #${current?.id ?? 'none'}`,
        };
      }
      return {
        pass: true,
        detail: `Set bookmark during MO playback, navigated to Basic Tests, and returned via bookmark to #${after.id} inside #MOA-NAV-080`,
      };
    },
  },
  {
    id: 'MOA-NAV-090',
    book: 'epub30-test-0320',
    description:
      'Verifies selecting "Section Navigation, Part 2" in the TOC starts Media Overlay playback at that destination section.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Basic Tests');
      await waitForChapterFrameWithSelector(page, '#MOA-BASIC-010', 6000);
      await page.locator('#read-aloud-toggle').click();
      const before = await waitForMediaOverlayHighlight(page, 8000);
      if (!before) return { pass: false, detail: 'Media Overlay did not start on Basic Tests' };

      await clickTocEntry(page, 'Section Navigation, Part 2');
      const destFrame = await waitForChapterFrameWithSelector(page, '#section-navigation-part-2', 6000);
      if (!destFrame) return { pass: false, detail: 'TOC jump to Section Navigation, Part 2 failed' };

      const after = await pollUntil(async () => {
        const hit = await waitForMediaOverlayHighlight(page, 1000);
        if (!hit?.id) return null;
        const inDest = await destFrame
          .evaluate((id) => Boolean(document.getElementById(id)), hit.id)
          .catch(() => false);
        return inDest ? hit : null;
      }, 6000);
      if (!after) {
        return { pass: false, detail: 'Media Overlay highlight did not move into more_navigation_tests.xhtml' };
      }
      return {
        pass: true,
        detail: `TOC jump to Section Navigation, Part 2 synchronized Media Overlay inside destination chapter (#${after.id})`,
      };
    },
  },
  {
    id: 'MOA-NAV-100',
    book: 'epub30-test-0320',
    description:
      'Verifies unattended continuous Media Overlay playback in paginated mode automatically turns pages via natural HTMLAudioElement timeupdate events (accelerated via installMediaOverlayPlaybackRateHook, without manual phrase stepping) while staying active.',
    async initPage(page) {
      await installMediaOverlayPlaybackRateHook(page, 16);
    },
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await selectReadingLayout(page, 'paginated');
      await clickTocEntry(page, 'Continuous playback across page turns');
      await waitForChapterFrameWithSelector(page, '#MOA-NAV-100', 6000);
      await page.locator('#read-aloud-toggle').click();
      const first = await waitForMediaOverlayHighlight(page, 8000);
      if (!first) return { pass: false, detail: 'Media Overlay did not start on #MOA-NAV-100' };

      const initialPage = await getPaginatedPageState(page);
      const initialProbe = await page.evaluate(
        () => window.__daisyAudioProbe?.() ?? { timeupdates: 0, playCalls: 0, lastCurrentTime: 0, lastPlaybackRate: 0 },
      );

      const autoTurn = await pollUntil(async () => {
        const nowPage = await getPaginatedPageState(page);
        if (!didPaginatedPositionAdvance(initialPage, nowPage, 'forward')) return null;
        const hit = await getMediaOverlayHighlightWithGeometry(page);
        if (!hit) return null;
        const changed = (hit.id && hit.id !== first.id) || (hit.text && hit.text !== first.text);
        if (!changed) return null;
        if (!isHighlightInVisiblePageViewport(hit, nowPage)) return null;
        const pressed = await page.locator('#read-aloud-toggle').getAttribute('aria-pressed');
        if (pressed !== 'true') return null;
        const probe = await page.evaluate(
          () => window.__daisyAudioProbe?.() ?? { timeupdates: 0, playCalls: 0, lastCurrentTime: 0, lastPlaybackRate: 0 },
        );
        if (probe.timeupdates <= initialProbe.timeupdates) return null;
        return { nowPage, hit, pressed, probe };
      }, 15000);

      if (!autoTurn) {
        const finalPage = await getPaginatedPageState(page);
        const finalHit = await getMediaOverlayHighlightWithGeometry(page);
        const inViewport = finalHit ? isHighlightInVisiblePageViewport(finalHit, finalPage) : false;
        const pressed = await page.locator('#read-aloud-toggle').getAttribute('aria-pressed');
        const finalProbe = await page.evaluate(
          () => window.__daisyAudioProbe?.() ?? { timeupdates: 0, playCalls: 0, lastCurrentTime: 0, lastPlaybackRate: 0 },
        );
        return {
          pass: false,
          detail:
            `Unattended continuous playback did not trigger a timeupdate-driven paginated page turn ` +
            `(initialPage=${JSON.stringify({ sec: initialPage.sec, pageNum: initialPage.pageNum, totalPages: initialPage.totalPages })}, ` +
            `finalPage=${JSON.stringify({ sec: finalPage.sec, pageNum: finalPage.pageNum, totalPages: finalPage.totalPages })}, ` +
            `first=#${first.id ?? 'none'}, final=#${finalHit?.id ?? 'none'}, inViewport=${inViewport}, pressed=${pressed}, ` +
            `timeupdates=${initialProbe.timeupdates}->${finalProbe.timeupdates})`,
        };
      }
      return {
        pass: true,
        detail:
          `Unattended Media Overlay playback auto-turned paginated page (${initialPage.sec} p.${initialPage.pageNum} -> ${autoTurn.nowPage.sec} p.${autoTurn.nowPage.pageNum}) ` +
          `via natural timeupdate events (${initialProbe.timeupdates}->${autoTurn.probe.timeupdates}) while active (#${first.id} -> #${autoTurn.hit.id})`,
      };
    },
  },

  // =========================================================================
  // epub30-test-0330: EPUB 3 MathML Accessibility Tests
  // (math-030, math-040, math-050, math-110, math-130, math-140 require
  // external AT MathML sub-expression navigation/highlighting and are
  // intentionally left not_covered.)
  // =========================================================================
  {
    id: 'math-010',
    book: 'epub30-test-0330',
    description:
      'Verifies fallback math image #exp7 loads visibly and exposes its full alt-text in the Chromium accessibility tree.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '010 Support for fallback mechanism');
      const frame = await waitForChapterFrameWithSelector(page, '#math-010 img#exp7', 6000);
      if (!frame) return { pass: false, detail: 'Could not navigate to #math-010' };
      const imgReady = await pollUntil(async () => {
        const res = await frame
          .evaluate(() => {
            const img = document.querySelector('#math-010 img#exp7');
            const r = img?.getBoundingClientRect();
            return { w: img?.naturalWidth ?? 0, rw: r?.width ?? 0, rh: r?.height ?? 0 };
          })
          .catch(() => null);
        return res && res.w > 0 && res.rw > 0 && res.rh > 0 ? res : null;
      }, 5000);
      if (!imgReady) return { pass: false, detail: 'Fallback image #exp7 did not render visibly' };

      const expectedAlt =
        'y minus y sub 1, equals, the fraction with numerator y sub 2 minus y sub 1, and denominator x sub 2 minus x sub 1, times open paren x minus x sub 1 close paren';
      const axNodes = await getChapterAXNodes(page);
      const axImg = axNodes.find((n) => n.role === 'image' && n.name.trim() === expectedAlt);
      if (!axImg) {
        return {
          pass: false,
          detail: `Chromium AXTree did not expose role=image with expected alt text for #exp7 (found ${axNodes.filter((n) => n.role === 'image').length} image AXNodes)`,
        };
      }
      return {
        pass: true,
        detail: `Visible fallback image (${imgReady.w}px) exposed in AXTree with full alt-text (${axImg.name.length} chars)`,
      };
    },
  },
  {
    id: 'math-060',
    book: 'epub30-test-0330',
    description:
      'Verifies inline MathML in #math-060 renders inline with real stacked fraction (<mfrac>) and lowered subscript (<msub>) geometry.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '060 Rendering of inline MathML');
      const frame = await waitForChapterFrameWithSelector(page, '#math-060 math', 6000);
      if (!frame) return { pass: false, detail: 'Could not navigate to #math-060' };
      const geom = await inspectMathMLFractionGeometry(frame, '#math-060 math');
      if (!geom.ok || geom.display === 'block') {
        return { pass: false, detail: `Inline MathML layout check failed in #math-060: ${JSON.stringify(geom)}` };
      }
      return {
        pass: true,
        detail: `Inline MathML rendered (${geom.width.toFixed(1)}x${geom.height.toFixed(1)}px, display=${geom.display}, stacked fraction & lowered subscript verified)`,
      };
    },
  },
  {
    id: 'math-070',
    book: 'epub30-test-0330',
    description:
      'Verifies block MathML in #math-070 renders as a block with real stacked fraction (<mfrac>) and lowered subscript (<msub>) geometry.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '070 Rendering of block MathML');
      const frame = await waitForChapterFrameWithSelector(page, '#math-070 math', 6000);
      if (!frame) return { pass: false, detail: 'Could not navigate to #math-070' };
      const geom = await inspectMathMLFractionGeometry(frame, '#math-070 math');
      if (!geom.ok) {
        return { pass: false, detail: `Block MathML layout check failed in #math-070: ${JSON.stringify(geom)}` };
      }
      return {
        pass: true,
        detail: `Block MathML rendered (${geom.width.toFixed(1)}x${geom.height.toFixed(1)}px, stacked fraction & lowered subscript verified)`,
      };
    },
  },
  {
    id: 'math-080',
    book: 'epub30-test-0330',
    description:
      'Verifies SVG image exposes alt-text and details relation in the AXTree, and expanding <details> reveals rendered MathML (not raw markup) in the AXTree and layout.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '080 Support for SVG alt-text and MathML inside details');
      const frame = await waitForChapterFrameWithSelector(page, '#math-080 details#gk123 > summary', 6000);
      if (!frame) return { pass: false, detail: 'Could not navigate to #math-080' };

      const beforeAx = await getChapterAXNodes(page);
      const axImg = beforeAx.find(
        (n) => n.role === 'image' && /SVG Image Alt: y minus y sub 1/i.test(n.name) && n.props.details === 'gk123',
      );
      const beforeSummary = beforeAx.find((n) => n.role === 'DisclosureTriangle' && /MathML Presentation/i.test(n.name));
      if (!axImg || !beforeSummary || beforeSummary.props.expanded !== false) {
        return {
          pass: false,
          detail: `Expected AXTree image with SVG alt + details=gk123 and collapsed DisclosureTriangle (img=${Boolean(axImg)}, summary=${JSON.stringify(beforeSummary)})`,
        };
      }

      await frame.locator('#math-080 details#gk123 > summary').first().click();
      const geom = await pollUntil(async () => {
        const g = await inspectMathMLFractionGeometry(frame, '#math-080 math#math1').catch(() => null);
        return g && g.ok ? g : null;
      }, 5000);
      if (!geom) {
        return { pass: false, detail: 'Expanded <details> did not render valid MathML fraction/subscript geometry in #math-080' };
      }

      const afterAx = await getChapterAXNodes(page);
      const afterSummary = afterAx.find((n) => n.role === 'DisclosureTriangle' && /MathML Presentation/i.test(n.name));
      const mathNode = afterAx.find((n) => n.role === 'MathMLMath');
      if (!afterSummary || afterSummary.props.expanded !== true || !mathNode) {
        return {
          pass: false,
          detail: `After expansion expected expanded=true DisclosureTriangle and MathMLMath AXNode (summary=${JSON.stringify(afterSummary)}, math=${Boolean(mathNode)})`,
        };
      }
      return {
        pass: true,
        detail: `AXTree exposed SVG alt + details=gk123, expanded DisclosureTriangle, and rendered MathML (${geom.width.toFixed(1)}x${geom.height.toFixed(1)}px)`,
      };
    },
  },
  {
    id: 'math-090',
    book: 'epub30-test-0330',
    description:
      'Verifies MathML with <annotation-xml> fallback PNG renders MathML geometry, exposes MathMLMath without fallback image in AXTree, and Read Aloud does not speak fallback alt-text.',
    initPage: installDeterministicSpeechStub,
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(
        page,
        '090 MathML with Fallback PNG image in MathML Annotation on a reading system which supports MathML',
      );
      const frame = await waitForChapterFrameWithSelector(page, '#math-090 math', 6000);
      if (!frame) return { pass: false, detail: 'Could not navigate to #math-090' };

      const geom = await inspectMathMLFractionGeometry(frame, '#math-090 math');
      const annotVisible = await frame.evaluate(() => {
        const img = document.querySelector('#math-090 math annotation-xml img');
        const r = img?.getBoundingClientRect();
        return Boolean(r && r.width > 0 && r.height > 0);
      });
      if (!geom.ok || annotVisible) {
        return { pass: false, detail: `MathML layout failed or annotation-xml img visible (geom=${JSON.stringify(geom)}, annotVisible=${annotVisible})` };
      }

      const axNodes = await getChapterAXNodes(page);
      const hasMathAx = axNodes.some((n) => n.role === 'MathMLMath');
      const leakedFallbackAx = axNodes.some(
        (n) => n.role === 'image' && /MathML annotation fallback/i.test(n.name),
      );
      if (!hasMathAx || leakedFallbackAx) {
        return {
          pass: false,
          detail: `AXTree check failed in #math-090 (hasMathAx=${hasMathAx}, leakedFallbackAx=${leakedFallbackAx})`,
        };
      }

      await page.locator('#read-aloud-toggle').click();
      await waitForSpeechCount(page, 1, 6000);
      const snap = await collectAllSpeechUtterances(page, 60);
      const spokeFallback = snap.utterances.some((u) => /MathML annotation fallback/i.test(u.text));
      const spokeMath = snap.utterances.some(
        (u) => /y\s+minus\s+y\s+sub\s+1/i.test(u.text) && /fraction|over/i.test(u.text),
      );
      if (spokeFallback || !spokeMath) {
        return {
          pass: false,
          detail: `Read Aloud check failed in #math-090 (spokeMath=${spokeMath}, spokeFallback=${spokeFallback})`,
        };
      }
      return {
        pass: true,
        detail: `Rendered MathML (${geom.width.toFixed(1)}x${geom.height.toFixed(1)}px), exposed MathMLMath without fallback image in AXTree, and spoke MathML without annotation fallback`,
      };
    },
  },
  {
    id: 'math-150',
    book: 'epub30-test-0330',
    description:
      'Verifies Read Aloud speaks the #math-150 MathML expression with equals, fraction, and subscripts.',
    initPage: installDeterministicSpeechStub,
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '150 MathML Read-Aloud');
      const frame = await waitForChapterFrameWithSelector(page, '#math-150 math', 6000);
      if (!frame) return { pass: false, detail: 'Could not navigate to #math-150 with <math>' };
      await page.locator('#read-aloud-toggle').click();
      await waitForSpeechCount(page, 1, 6000);
      const snap = await collectAllSpeechUtterances(page, 80);
      const mathU = snap.utterances.find((u) => {
        const t = u.text.trim();
        if (/Either the MathML/i.test(t)) return false;
        const hasSub = /y\s+sub\s+1/i.test(t) && /y\s+sub\s+2/i.test(t) && /x\s+sub\s+1/i.test(t);
        const hasEqAndFrac = /equals/i.test(t) && /StartFraction|fraction|over/i.test(t);
        return hasSub && hasEqAndFrac;
      });
      if (!mathU) {
        return {
          pass: false,
          detail: `No MathML utterance with equals, fraction, and subscripts emitted across ${snap.utterances.length} utterances`,
        };
      }
      return { pass: true, detail: `Read Aloud spoke MathML with fraction and subscripts: "${mathU.text.slice(0, 70)}"` };
    },
  },

  // =========================================================================
  // epub30-test-0340: Extended Descriptions Tests
  // =========================================================================
  {
    id: 'extdesc-010',
    book: 'epub30-test-0340',
    description:
      'Verifies Chromium AXTree exposes the details relation (details="image1-extended-desc") on the <img> inside <figure>.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '010 Detection of aria-details on image (img element) in figure element');
      const frame = await waitForChapterFrameWithSelector(page, 'figure img[aria-details="image1-extended-desc"]', 6000);
      if (!frame) return { pass: false, detail: 'Could not find figure img[aria-details="image1-extended-desc"]' };
      const axNodes = await getChapterAXNodes(page);
      const imgNode = axNodes.find((n) => n.role === 'image' && n.props.details === 'image1-extended-desc');
      if (!imgNode) {
        return { pass: false, detail: 'Chromium AXTree did not expose details="image1-extended-desc" on image AXNode' };
      }
      return {
        pass: true,
        detail: `AXTree exposed role=image with details="image1-extended-desc" (name="${imgNode.name.slice(0, 50)}")`,
      };
    },
  },
  {
    id: 'extdesc-020',
    book: 'epub30-test-0340',
    description:
      'Verifies keyboard activation on img[aria-details] inside <figure> moves focus to the extended description inside <figcaption>.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '020 Moving to extended description inside figcaption');
      const frame = await waitForChapterFrameWithSelector(page, 'figure img[aria-details="image1-extended-desc"]', 6000);
      if (!frame) return { pass: false, detail: 'Could not find figure img[aria-details="image1-extended-desc"]' };
      const img = frame.locator('figure img[aria-details="image1-extended-desc"]').first();
      await img.focus();
      await page.keyboard.press('Enter');
      const moved = await pollUntil(async () => {
        return frame
          .evaluate(() => {
            const target = document.getElementById('image1-extended-desc');
            const active = document.activeElement;
            return Boolean(target && active && (active === target || target.contains(active)));
          })
          .catch(() => false);
      }, 4000);
      if (!moved) {
        return { pass: false, detail: 'Pressing Enter on img[aria-details] did not move focus to #image1-extended-desc' };
      }
      return { pass: true, detail: 'Keyboard activation on img[aria-details] moved focus into #image1-extended-desc inside <figcaption>' };
    },
  },
  {
    id: 'extdesc-030',
    book: 'epub30-test-0340',
    description:
      'Verifies <details>/<summary> inside <figcaption> is exposed as a DisclosureTriangle in AXTree, expands immediately after <summary>, and retains focus on <summary> when collapsed.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '030 Detection and utilization of details and summary elements inside figcaption');
      const frame = await waitForChapterFrameWithSelector(page, 'figcaption details#image1-extended-desc > summary', 6000);
      if (!frame) return { pass: false, detail: 'Could not find figcaption details#image1-extended-desc' };

      const beforeAx = await getChapterAXNodes(page);
      const beforeTri = beforeAx.find((n) => n.role === 'DisclosureTriangle' && n.props.expanded === false);
      if (!beforeTri) {
        return { pass: false, detail: 'AXTree did not report collapsed DisclosureTriangle for <figcaption> <details>' };
      }

      const beforeH = await frame.evaluate(() => document.getElementById('image1-extended-desc')?.getBoundingClientRect().height ?? 0);
      const summary = frame.locator('figcaption details#image1-extended-desc > summary').first();
      await summary.click();

      const expanded = await frame.evaluate(() => {
        const d = document.getElementById('image1-extended-desc');
        const s = d?.querySelector('summary');
        const content = s?.nextElementSibling;
        return {
          open: Boolean(d?.open),
          h: d?.getBoundingClientRect().height ?? 0,
          contentBelowSummary: Boolean(s && content && content.getBoundingClientRect().top >= s.getBoundingClientRect().bottom - 2),
        };
      });
      const openAx = await getChapterAXNodes(page);
      const openExpandedCount = openAx.filter(
        (n) => n.role === 'DisclosureTriangle' && n.name === beforeTri.name && n.props.expanded === true,
      ).length;
      if (!expanded.open || expanded.h <= beforeH || !expanded.contentBelowSummary || openExpandedCount < 1) {
        return { pass: false, detail: `Expand failed: ${JSON.stringify(expanded)}, expandedCount=${openExpandedCount}` };
      }

      await summary.click();
      const afterCollapse = await frame.evaluate(() => {
        const d = document.getElementById('image1-extended-desc');
        const s = d?.querySelector('summary');
        return {
          open: Boolean(d?.open),
          focusOnSummary: document.activeElement === s,
        };
      });
      const closedAx = await getChapterAXNodes(page);
      const closedExpandedCount = closedAx.filter(
        (n) => n.role === 'DisclosureTriangle' && n.name === beforeTri.name && n.props.expanded === true,
      ).length;
      if (afterCollapse.open || !afterCollapse.focusOnSummary || closedExpandedCount !== 0) {
        return { pass: false, detail: `Collapse failed: ${JSON.stringify(afterCollapse)}, closedExpandedCount=${closedExpandedCount}` };
      }
      return {
        pass: true,
        detail: `DisclosureTriangle toggled expanded=false->true->false (${beforeH.toFixed(0)}px -> ${expanded.h.toFixed(0)}px) and kept focus on <summary>`,
      };
    },
  },
  {
    id: 'extdesc-040',
    book: 'epub30-test-0340',
    description:
      'Verifies Chromium AXTree exposes the details relation (details="image2-extended-desc") on the standalone <img>.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '040 Detection of aria-details');
      const frame = await waitForChapterFrameWithSelector(page, 'img[aria-details="image2-extended-desc"]', 6000);
      if (!frame) return { pass: false, detail: 'Could not find img[aria-details="image2-extended-desc"]' };
      const axNodes = await getChapterAXNodes(page);
      const imgNode = axNodes.find((n) => n.role === 'image' && n.props.details === 'image2-extended-desc');
      if (!imgNode) {
        return { pass: false, detail: 'Chromium AXTree did not expose details="image2-extended-desc" on image AXNode' };
      }
      return {
        pass: true,
        detail: `AXTree exposed role=image with details="image2-extended-desc" (name="${imgNode.name.slice(0, 50)}")`,
      };
    },
  },
  {
    id: 'extdesc-050',
    book: 'epub30-test-0340',
    description:
      'Verifies keyboard activation on img[aria-details="image2-extended-desc"] moves focus to the adjacent extended description.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '050 Moving to extended description next to the image');
      const frame = await waitForChapterFrameWithSelector(page, 'img[aria-details="image2-extended-desc"]', 6000);
      if (!frame) return { pass: false, detail: 'Could not find img[aria-details="image2-extended-desc"]' };
      await frame.locator('img[aria-details="image2-extended-desc"]').first().focus();
      await page.keyboard.press('Enter');
      const moved = await pollUntil(async () => {
        return frame
          .evaluate(() => {
            const target = document.getElementById('image2-extended-desc');
            const active = document.activeElement;
            return Boolean(target && active && (active === target || target.contains(active)));
          })
          .catch(() => false);
      }, 4000);
      if (!moved) {
        return { pass: false, detail: 'Pressing Enter on img[aria-details] did not move focus to #image2-extended-desc' };
      }
      return { pass: true, detail: 'Keyboard activation moved focus to adjacent #image2-extended-desc' };
    },
  },
  {
    id: 'extdesc-060',
    book: 'epub30-test-0340',
    description:
      'Verifies standalone <details>/<summary> (#image2-extended-desc) is exposed as a DisclosureTriangle in AXTree, expands below <summary>, and retains focus on collapse.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '060 Detection and utilization of details and summary elements');
      const frame = await waitForChapterFrameWithSelector(page, 'details#image2-extended-desc > summary', 6000);
      if (!frame) return { pass: false, detail: 'Could not find details#image2-extended-desc' };

      const beforeH = await frame.evaluate(() => document.getElementById('image2-extended-desc')?.getBoundingClientRect().height ?? 0);
      const summary = frame.locator('details#image2-extended-desc > summary').first();
      const summaryText = ((await summary.textContent()) ?? '').trim();

      const beforeAx = await getChapterAXNodes(page);
      const beforeTri = beforeAx.find((n) => n.role === 'DisclosureTriangle' && n.name.includes(summaryText) && n.props.expanded === false);
      if (!beforeTri) {
        return { pass: false, detail: `AXTree did not report collapsed DisclosureTriangle for "${summaryText}"` };
      }

      await summary.click();
      const expanded = await frame.evaluate(() => {
        const d = document.getElementById('image2-extended-desc');
        const s = d?.querySelector('summary');
        const content = s?.nextElementSibling;
        return {
          open: Boolean(d?.open),
          h: d?.getBoundingClientRect().height ?? 0,
          contentBelowSummary: Boolean(s && content && content.getBoundingClientRect().top >= s.getBoundingClientRect().bottom - 2),
        };
      });
      const openAx = await getChapterAXNodes(page);
      const openTri = openAx.find((n) => n.role === 'DisclosureTriangle' && n.props.expanded === true && n.name.includes(summaryText));
      if (!expanded.open || expanded.h <= beforeH || !expanded.contentBelowSummary || !openTri) {
        return { pass: false, detail: `Expand failed: ${JSON.stringify(expanded)}, openTri=${Boolean(openTri)}` };
      }

      await summary.click();
      const afterCollapse = await frame.evaluate(() => {
        const d = document.getElementById('image2-extended-desc');
        const s = d?.querySelector('summary');
        return { open: Boolean(d?.open), focusOnSummary: document.activeElement === s };
      });
      if (afterCollapse.open || !afterCollapse.focusOnSummary) {
        return { pass: false, detail: `Collapse failed: ${JSON.stringify(afterCollapse)}` };
      }
      return {
        pass: true,
        detail: `Standalone DisclosureTriangle toggled expanded (${beforeH.toFixed(0)}px -> ${expanded.h.toFixed(0)}px) and kept focus on <summary>`,
      };
    },
  },
  {
    id: 'extdesc-070',
    book: 'epub30-test-0340',
    description:
      'Verifies Chromium AXTree exposes details="image1-extended-desc" on the image pointing to the end-of-chapter description.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '070 Detection of aria-details on image (img element)');
      const frame = await waitForChapterFrameWithSelector(page, 'img[aria-details="image1-extended-desc"]', 6000);
      if (!frame) return { pass: false, detail: 'Could not find img[aria-details="image1-extended-desc"] in end-of-chapter test' };
      const axNodes = await getChapterAXNodes(page);
      const imgNode = axNodes.find((n) => n.role === 'image' && n.props.details === 'image1-extended-desc');
      if (!imgNode) {
        return { pass: false, detail: 'Chromium AXTree did not expose details="image1-extended-desc" in end-of-chapter test' };
      }
      return {
        pass: true,
        detail: `AXTree exposed role=image with details="image1-extended-desc" (name="${imgNode.name.slice(0, 50)}")`,
      };
    },
  },
  {
    id: 'extdesc-080',
    book: 'epub30-test-0340',
    description:
      'Verifies keyboard activation on img[aria-details] jumps to the end-of-chapter extended description #image1-extended-desc.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '080 Linking to extended description at end of chapter');
      const frame = await waitForChapterFrameWithSelector(page, 'img[aria-details="image1-extended-desc"]', 6000);
      if (!frame) return { pass: false, detail: 'Could not find img[aria-details="image1-extended-desc"]' };
      await frame.locator('img[aria-details="image1-extended-desc"]').first().focus();
      await page.keyboard.press('Enter');
      const moved = await pollUntil(async () => {
        return frame
          .evaluate(() => {
            const target = document.getElementById('image1-extended-desc');
            const active = document.activeElement;
            return Boolean(target && active && (active === target || target.contains(active)));
          })
          .catch(() => false);
      }, 4000);
      if (!moved) {
        return { pass: false, detail: 'Pressing Enter on img[aria-details] did not move focus to end-of-chapter #image1-extended-desc' };
      }
      return { pass: true, detail: 'Keyboard activation moved focus to end-of-chapter #image1-extended-desc' };
    },
  },
  {
    id: 'extdesc-090',
    book: 'epub30-test-0340',
    description:
      'Verifies clicking text hyperlink #image1-link moves focus to end-of-chapter #image1-extended-desc and clicking its backlink returns focus to #image1-link.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '090 Fallback technique for linking to extended description via text hyperlink');
      const frame = await waitForChapterFrameWithSelector(page, '#image1-link', 6000);
      if (!frame) return { pass: false, detail: 'Could not find #image1-link' };
      await frame.locator('#image1-link').click();
      const focusedDesc = await pollUntil(async () => {
        return frame
          .evaluate(() => {
            const target = document.getElementById('image1-extended-desc');
            const active = document.activeElement;
            return Boolean(target && active && (active === target || target.contains(active)));
          })
          .catch(() => false);
      }, 4000);
      if (!focusedDesc) {
        return { pass: false, detail: 'Activating #image1-link did not move focus to #image1-extended-desc' };
      }

      const backlink = frame.locator('#image1-extended-desc a[href="#image1-link"], #image1-extended-desc a[role="doc-backlink"]').first();
      if ((await backlink.count()) === 0) {
        return { pass: false, detail: 'End-of-chapter description backlink not found' };
      }
      await backlink.click();
      const returnedFocus = await pollUntil(async () => {
        return frame
          .evaluate(() => {
            const orig = document.getElementById('image1-link');
            const active = document.activeElement;
            return Boolean(orig && active && (active === orig || orig.contains(active) || active.id === 'image1'));
          })
          .catch(() => false);
      }, 4000);
      if (!returnedFocus) {
        return { pass: false, detail: 'Activating return backlink did not move focus back to #image1-link' };
      }
      return { pass: true, detail: 'Followed #image1-link -> focus moved to #image1-extended-desc -> backlink returned focus to #image1-link' };
    },
  },
  {
    id: 'extdesc-100',
    book: 'epub30-test-0340',
    description:
      'Verifies clicking image hyperlink #image2-link moves focus to end-of-chapter #image2-extended-desc and clicking its backlink returns focus to #image2-link.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '100 Fallback technique for linking to extended description via image hyperlink');
      const frame = await waitForChapterFrameWithSelector(page, '#image2-link', 6000);
      if (!frame) return { pass: false, detail: 'Could not find #image2-link' };
      await frame.locator('#image2-link').click();
      const focusedDesc = await pollUntil(async () => {
        return frame
          .evaluate(() => {
            const target = document.getElementById('image2-extended-desc');
            const active = document.activeElement;
            return Boolean(target && active && (active === target || target.contains(active)));
          })
          .catch(() => false);
      }, 4000);
      if (!focusedDesc) {
        return { pass: false, detail: 'Activating #image2-link did not move focus to #image2-extended-desc' };
      }

      const backlink = frame.locator('#image2-extended-desc a[href="#image2-link"], #image2-extended-desc a[role="doc-backlink"]').first();
      if ((await backlink.count()) === 0) {
        return { pass: false, detail: 'End-of-chapter description backlink for #image2-link not found' };
      }
      await backlink.click();
      const returnedFocus = await pollUntil(async () => {
        return frame
          .evaluate(() => {
            const orig = document.getElementById('image2-link');
            const active = document.activeElement;
            return Boolean(orig && active && (active === orig || orig.contains(active) || active.id === 'image2'));
          })
          .catch(() => false);
      }, 4000);
      if (!returnedFocus) {
        return { pass: false, detail: 'Activating return backlink did not move focus back to #image2-link' };
      }
      return { pass: true, detail: 'Followed #image2-link -> focus moved to #image2-extended-desc -> backlink returned focus to #image2-link' };
    },
  },
  {
    id: 'extdesc-110',
    book: 'epub30-test-0340',
    description:
      'Verifies Chromium AXTree computes the accessible description of the <img> from the <aside> inside <figcaption> via aria-describedby.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '110 aria-describedby points to an aside in a figcaption');
      const frame = await waitForChapterFrameWithSelector(page, 'img[aria-describedby~="image1-extended-desc"]', 10000);
      if (!frame) return { pass: false, detail: 'Could not find img[aria-describedby~="image1-extended-desc"]' };
      const axNodes = await getChapterAXNodes(page);
      const imgNode = axNodes.find(
        (n) =>
          n.role === 'image' &&
          n.description.includes('The chart shows the website hits for the first quarter of 2014'),
      );
      if (!imgNode) {
        return {
          pass: false,
          detail: 'Chromium AXTree did not compute the expected aria-describedby accessible description on the bar-chart image',
        };
      }
      return {
        pass: true,
        detail: `AXTree computed image accessible description (${imgNode.description.length} chars) from <aside> in <figcaption>`,
      };
    },
  },
  {
    id: 'extdesc-120',
    book: 'epub30-test-0340',
    description:
      'Verifies Chromium AXTree computes the accessible description of the peacock <img> from the end-of-chapter <aside> via aria-describedby.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '120 aria-describedby points to an aside at the end of chapter');
      const frame = await waitForChapterFrameWithSelector(page, 'img[aria-describedby="image2-extended-desc"]', 6000);
      if (!frame) return { pass: false, detail: 'Could not find img[aria-describedby="image2-extended-desc"]' };
      const axNodes = await getChapterAXNodes(page);
      const imgNode = axNodes.find(
        (n) =>
          n.role === 'image' &&
          n.description.includes('The male is metallic blue on the crown'),
      );
      if (!imgNode) {
        return {
          pass: false,
          detail: 'Chromium AXTree did not compute the expected aria-describedby accessible description on the peacock image',
        };
      }
      return {
        pass: true,
        detail: `AXTree computed image accessible description (${imgNode.description.length} chars) from end-of-chapter <aside>`,
      };
    },
  },
  {
    id: 'extdesc-150',
    book: 'epub30-test-0340',
    description:
      'Verifies block-level decorative image (role="presentation", alt="") is absent from the Chromium AXTree and skipped by Read Aloud.',
    initPage: installDeterministicSpeechStub,
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '150 Block-level image with role="presentation" and empty alt');
      const frame = await waitForChapterFrameWithSelector(page, '#extdesc-150 img', 6000);
      if (!frame) return { pass: false, detail: 'Could not find #extdesc-150 img' };

      const axNodes = await getChapterAXNodes(page);
      const imageNodes = axNodes.filter((n) => n.role === 'image');
      if (imageNodes.length > 0) {
        return {
          pass: false,
          detail: `Expected zero role=image AXNodes for decorative image, found ${JSON.stringify(imageNodes)}`,
        };
      }

      await page.locator('#read-aloud-toggle').click();
      await waitForSpeechCount(page, 1, 6000);
      const snap = await collectAllSpeechUtterances(page, 60);
      const texts = snap.utterances.map((u) => u.text.trim());
      const beforeIdx = texts.findIndex((t) => /This text is before the image/i.test(t));
      const afterIdx = texts.findIndex((t, i) => i > beforeIdx && /and this text is after the image/i.test(t));
      if (beforeIdx === -1 || afterIdx === -1 || afterIdx !== beforeIdx + 1) {
        return {
          pass: false,
          detail: `Expected adjacent Read Aloud utterances around decorative block image (before=${beforeIdx}, after=${afterIdx})`,
        };
      }
      return {
        pass: true,
        detail: 'Block decorative image omitted from AXTree (0 image nodes) and skipped seamlessly by Read Aloud',
      };
    },
  },
  {
    id: 'extdesc-160',
    book: 'epub30-test-0340',
    description:
      'Verifies inline decorative graphic (role="presentation", alt="") is absent from the Chromium AXTree and skipped by Read Aloud.',
    initPage: installDeterministicSpeechStub,
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '160 Inline graphic with role="presentation" and empty alt');
      const frame = await waitForChapterFrameWithSelector(page, '#extdesc-160 img', 6000);
      if (!frame) return { pass: false, detail: 'Could not find #extdesc-160 img' };

      const axNodes = await getChapterAXNodes(page);
      const imageNodes = axNodes.filter((n) => n.role === 'image');
      if (imageNodes.length > 0) {
        return {
          pass: false,
          detail: `Expected zero role=image AXNodes for decorative inline image, found ${JSON.stringify(imageNodes)}`,
        };
      }

      await page.locator('#read-aloud-toggle').click();
      await waitForSpeechCount(page, 1, 6000);
      const snap = await collectAllSpeechUtterances(page, 60);
      const texts = snap.utterances.map((u) => u.text.trim());
      const beforeIdx = texts.findIndex((t) => /This sentence is before the image/i.test(t));
      const afterIdx = texts.findIndex((t, i) => i >= beforeIdx && /This sentence is after the image/i.test(t));
      if (beforeIdx === -1 || afterIdx === -1 || afterIdx - beforeIdx > 1) {
        return {
          pass: false,
          detail: `Expected uninterrupted Read Aloud across decorative inline image (before=${beforeIdx}, after=${afterIdx})`,
        };
      }
      return {
        pass: true,
        detail: 'Inline decorative graphic omitted from AXTree (0 image nodes) and skipped seamlessly by Read Aloud',
      };
    },
  },
  {
    id: 'extdesc-170',
    book: 'epub30-test-0340',
    description:
      'Verifies expanding a long <details> element in both scrolled and paginated views reveals the full description and leaves the End-of-Chapter heading unclipped.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      const verifyMode = async (mode) => {
        await selectReadingLayout(page, mode);
        await clickTocEntry(page, '170 Expanding details and ease of reading');
        const frame = await waitForChapterFrameWithSelector(page, '#extdesc-170 ~ details > summary', 6000);
        if (!frame) return { ok: false, reason: `Could not find #extdesc-170 details in ${mode}` };
        const beforeH = await frame.evaluate(() => document.querySelector('#extdesc-170 ~ details')?.getBoundingClientRect().height ?? 0);
        await frame.locator('#extdesc-170 ~ details > summary').first().click();
        const after = await frame.evaluate(() => {
          const d = document.querySelector('#extdesc-170 ~ details');
          const endHeading = Array.from(document.querySelectorAll('h2')).find((h) =>
            /This is at the end of the chapter/i.test(h.textContent ?? ''),
          );
          const endP = endHeading?.nextElementSibling;
          const hRect = endHeading?.getBoundingClientRect();
          const pRect = endP?.getBoundingClientRect();
          return {
            open: Boolean(d?.open),
            h: d?.getBoundingClientRect().height ?? 0,
            hasEndHeading: Boolean(endHeading && hRect && hRect.width > 0 && hRect.height > 0),
            hasEndP: Boolean(endP && pRect && pRect.width > 0 && pRect.height > 0),
          };
        });
        await frame.locator('#extdesc-170 ~ details > summary').first().click();
        if (!after.open || after.h <= beforeH || !after.hasEndHeading || !after.hasEndP) {
          return { ok: false, reason: `${mode} expand failed (beforeH=${beforeH}, after=${JSON.stringify(after)})` };
        }
        return { ok: true, h: after.h };
      };

      const scrolled = await verifyMode('scrolled');
      if (!scrolled.ok) return { pass: false, detail: scrolled.reason };
      const paginated = await verifyMode('paginated');
      if (!paginated.ok) return { pass: false, detail: paginated.reason };
      return {
        pass: true,
        detail: `Expanded long <details> in both scrolled (${scrolled.h.toFixed(0)}px) and paginated views with End-of-Chapter heading unclipped`,
      };
    },
  },
  {
    id: 'extdesc-180',
    book: 'epub30-test-0340',
    description:
      'Verifies expanding then collapsing <details> in both scrolled and paginated views collapses extra space/pages and keeps the End-of-Chapter heading directly after <details>.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      const verifyCollapse = async (mode) => {
        await selectReadingLayout(page, mode);
        await clickTocEntry(page, '180 Collapsing and pagination');
        const frame = await waitForChapterFrameWithSelector(page, '#extdesc-180 ~ details > summary', 6000);
        if (!frame) return { ok: false, reason: `Could not find #extdesc-180 details in ${mode}` };

        const measure = () =>
          frame.evaluate(() => {
            const d = document.querySelector('#extdesc-180 ~ details');
            const endH = Array.from(document.querySelectorAll('h2')).find((h) =>
              /This is at the end of the chapter/i.test(h.textContent ?? ''),
            );
            const dRect = d?.getBoundingClientRect();
            const hRect = endH?.getBoundingClientRect();
            return {
              open: Boolean(d?.open),
              scrollHeight: document.documentElement.scrollHeight,
              scrollWidth: document.documentElement.scrollWidth,
              detailsHeight: dRect?.height ?? 0,
              gapY: dRect && hRect ? Math.round(hRect.top - dRect.bottom) : 9999,
            };
          });

        const before = await measure();
        const summary = frame.locator('#extdesc-180 ~ details > summary').first();
        await summary.click();
        await page.waitForTimeout(150);
        const expanded = await measure();
        await summary.click();
        await page.waitForTimeout(150);
        const collapsed = await measure();

        const grew =
          expanded.open &&
          (expanded.detailsHeight > before.detailsHeight + 20 ||
            expanded.scrollHeight > before.scrollHeight + 20 ||
            expanded.scrollWidth > before.scrollWidth + 20);
        const shrunkBack =
          !collapsed.open &&
          Math.abs(collapsed.detailsHeight - before.detailsHeight) <= 10 &&
          Math.abs(collapsed.scrollHeight - before.scrollHeight) <= 20 &&
          Math.abs(collapsed.scrollWidth - before.scrollWidth) <= 20 &&
          collapsed.gapY < 100;
        if (!grew || !shrunkBack) {
          return {
            ok: false,
            reason: `${mode} collapse left space/pages (before=${JSON.stringify(before)}, expanded=${JSON.stringify(expanded)}, collapsed=${JSON.stringify(collapsed)})`,
          };
        }
        return { ok: true, before, expanded, collapsed };
      };

      const scrolled = await verifyCollapse('scrolled');
      if (!scrolled.ok) return { pass: false, detail: scrolled.reason };
      const paginated = await verifyCollapse('paginated');
      if (!paginated.ok) return { pass: false, detail: paginated.reason };
      return {
        pass: true,
        detail: `Expanded and collapsed <details> in both scrolled and paginated views with zero leftover space/pages`,
      };
    },
  },
  {
    id: 'extdesc-220',
    book: 'epub30-test-0340',
    description:
      'Verifies cross-document link #image3-link jumps directly to #image3-extended-desc (not top of page) and its backlink returns to #extdesc-220.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '220 Extended Description Link to End of Book with Multiple Descriptions');
      const frame = await waitForChapterFrameWithSelector(page, '#image3-link', 6000);
      if (!frame) return { pass: false, detail: 'Could not find #image3-link in #extdesc-220' };
      await frame.locator('#image3-link').click();
      const destFrame = await waitForChapterFrameWithSelector(page, '#image3-extended-desc', 6000);
      if (!destFrame) return { pass: false, detail: 'Cross-file link did not navigate to #image3-extended-desc' };

      const landedDirectly = await pollUntil(async () => {
        return destFrame
          .evaluate(() => {
            const target = document.getElementById('image3-extended-desc');
            if (!target) return false;
            const r = target.getBoundingClientRect();
            const active = document.activeElement;
            const inView = r.top >= -50 && r.top < window.innerHeight;
            const focused = Boolean(active && (active === target || target.contains(active)));
            return inView || focused;
          })
          .catch(() => false);
      }, 4000);
      if (!landedDirectly) {
        return { pass: false, detail: 'Cross-file link landed at top of page instead of directly on #image3-extended-desc' };
      }

      const backBtn = destFrame.locator('#image3-extended-desc a[href*="testDetailsEndOfBook.xhtml"]').first();
      if ((await backBtn.count()) === 0) {
        return { pass: false, detail: 'Backlink to testDetailsEndOfBook.xhtml not found inside #image3-extended-desc' };
      }
      await backBtn.click();
      const returned = await waitForChapterFrameWithSelector(page, '#extdesc-220', 6000);
      if (!returned) return { pass: false, detail: 'Backlink did not return to #extdesc-220' };
      return { pass: true, detail: 'Jumped directly to #image3-extended-desc and returned to #extdesc-220 via backlink' };
    },
  },
  {
    id: 'extdesc-230',
    book: 'epub30-test-0340',
    description:
      'Verifies cross-document link #image3-link jumps directly to #image3-extended-desc in the single-description file and its backlink returns to #extdesc-230.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '230 Extended Description Link to End of Book with Single Description');
      const frame = await waitForChapterFrameWithSelector(page, '#image3-link', 6000);
      if (!frame) return { pass: false, detail: 'Could not find #image3-link in #extdesc-230' };
      await frame.locator('#image3-link').click();
      const destFrame = await waitForChapterFrameWithSelector(page, '#image3-extended-desc', 6000);
      if (!destFrame) return { pass: false, detail: 'Cross-file link did not navigate to #image3-extended-desc' };

      const landedDirectly = await pollUntil(async () => {
        return destFrame
          .evaluate(() => {
            const target = document.getElementById('image3-extended-desc');
            if (!target) return false;
            const r = target.getBoundingClientRect();
            const active = document.activeElement;
            const inView = r.top >= -50 && r.top < window.innerHeight;
            const focused = Boolean(active && (active === target || target.contains(active)));
            return inView || focused;
          })
          .catch(() => false);
      }, 4000);
      if (!landedDirectly) {
        return { pass: false, detail: 'Cross-file link did not land directly on #image3-extended-desc' };
      }

      const backBtn = destFrame.locator('#image3-extended-desc a[href*="testDetailsEndOfBookSingle.xhtml"]').first();
      if ((await backBtn.count()) === 0) {
        return { pass: false, detail: 'Backlink to testDetailsEndOfBookSingle.xhtml not found inside #image3-extended-desc' };
      }
      await backBtn.click();
      const returned = await waitForChapterFrameWithSelector(page, '#extdesc-230', 6000);
      if (!returned) return { pass: false, detail: 'Backlink did not return to #extdesc-230' };
      return { pass: true, detail: 'Jumped directly to #image3-extended-desc and returned to #extdesc-230 via backlink' };
    },
  },
];
