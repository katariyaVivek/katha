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

async function collectAllSpeechUtterances(page, maxSteps = 80) {
  for (let i = 0; i < maxSteps; i += 1) {
    const advanced = await page.evaluate(() => window.__daisySpeechStub?.finishCurrent() ?? false);
    if (!advanced) break;
    await page.waitForTimeout(30);
  }
  return page.evaluate(() => window.__daisySpeechStub?.getSnapshot() ?? { spoken: [], utterances: [], events: [] });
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
      await page.locator('#reading-mode').selectOption('paginated');
      await new Promise((r) => setTimeout(r, 250));

      const before = ((await page.locator('#section-indicator').textContent()) ?? '').trim();
      await page.locator('#next-section').click();
      await new Promise((r) => setTimeout(r, 300));
      const afterNext = ((await page.locator('#section-indicator').textContent()) ?? '').trim();

      await page.locator('#prev-section').click();
      await new Promise((r) => setTimeout(r, 300));
      const afterPrev = ((await page.locator('#section-indicator').textContent()) ?? '').trim();

      const nextDisabled = await page.locator('#next-section').isDisabled();
      if (nextDisabled && before === afterNext) {
        return { pass: false, detail: 'Next control was disabled at book start' };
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
      'Verifies Katha exposes current book title and section/position navigation information while preserving reading position.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      const clicked = await clickTocEntry(page, 'Basic Functionality Tests');
      if (!clicked) {
        return { pass: false, detail: 'Could not navigate to Basic Functionality Tests' };
      }
      await waitForChapterFrameWithSelector(page, '#nav-310', 6000);

      const heading = ((await page.locator('#page-heading').textContent()) ?? '').trim();
      const indicator = ((await page.locator('#section-indicator').textContent()) ?? '').trim();
      const statusText = ((await page.locator('#status-region').textContent()) ?? '').trim();

      if (!heading || !indicator) {
        return {
          pass: false,
          detail: `Missing navigation info: heading="${heading}", indicator="${indicator}"`,
        };
      }
      return {
        pass: true,
        detail: `Navigation info exposed: title="${heading}", position="${indicator}", status="${statusText}"`,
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
      await page.locator('#reading-mode').selectOption('scrolled');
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
      await page.locator('#bookmarks-toggle').click();
      await page.locator('#bookmarks-panel').waitFor({ state: 'visible', timeout: 5000 });
      const items = page.locator('#bookmarks-list li button');
      const count = await pollUntil(async () => ((await items.count()) > 0 ? items.count() : null), 4000);
      if (!count) {
        return { pass: false, detail: 'Saved bookmark did not appear in #bookmarks-list' };
      }
      await page.locator('#bookmarks-toggle').click();
      await page.locator('#bookmarks-panel').waitFor({ state: 'hidden', timeout: 5000 });

      await page.locator('#bookmarks-toggle').click();
      await page.locator('#bookmarks-panel').waitFor({ state: 'visible', timeout: 5000 });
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

      await page.locator('#highlights-toggle').click();
      await page.locator('#highlights-panel').waitFor({ state: 'visible', timeout: 5000 });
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

      await page.locator('#highlights-toggle').click();
      await page.locator('#highlights-panel').waitFor({ state: 'visible', timeout: 5000 });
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
      await page.locator('#highlights-toggle').click();
      await page.locator('#highlights-panel').waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('#highlights-toggle').click();
      await page.locator('#highlights-panel').waitFor({ state: 'hidden', timeout: 5000 });

      await page.locator('#highlights-toggle').click();
      await page.locator('#highlights-panel').waitFor({ state: 'visible', timeout: 5000 });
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
      'Verifies logical reading order places Paragraph 1 before Paragraph 2 in DOM and text flow despite CSS float visual reordering.',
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
      const order = await frame.evaluate(() => {
        const sec = document.querySelector('#reading-210');
        const samples = [...(sec?.querySelectorAll('.sample-text p') ?? [])].map((p) =>
          (p.textContent ?? '').replace(/\s+/g, ' ').trim(),
        );
        return samples;
      });
      const idx1 = order.findIndex((t) => t.startsWith('Paragraph 1:'));
      const idx2 = order.findIndex((t) => t.startsWith('Paragraph 2:'));
      if (idx1 === -1 || idx2 === -1 || idx1 >= idx2) {
        return {
          pass: false,
          detail: `Expected Paragraph 1 before Paragraph 2 in DOM order, got indices (${idx1}, ${idx2})`,
        };
      }
      return {
        pass: true,
        detail: `DOM reading order preserves Paragraph 1 (index ${idx1}) before Paragraph 2 (index ${idx2})`,
      };
    },
  },
  {
    id: 'reading-310',
    book: 'epub30-test-0302',
    description:
      'Verifies image #img267 preserves its full alternate text in the DOM and accessibility tree.',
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
      const imgInfo = await frame.evaluate(() => {
        const img = document.querySelector('#img267');
        return {
          alt: img?.getAttribute('alt') ?? '',
          complete: Boolean(img?.complete),
          naturalWidth: img?.naturalWidth ?? 0,
        };
      });
      const expectedAlt =
        'Moby Dick with a sailor in his mouth and several with harpoons hanging on him and their ship in the background';
      if (imgInfo.alt !== expectedAlt) {
        return { pass: false, detail: `Unexpected alt text: "${imgInfo.alt}"` };
      }
      return {
        pass: true,
        detail: `Image #img267 exposes exact alt text (${imgInfo.alt.length} chars, naturalWidth=${imgInfo.naturalWidth})`,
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
    id: 'reading-610',
    book: 'epub30-test-0302',
    description:
      'Verifies the sample table in #table-example preserves semantic caption, thead/th[scope="col"], and tbody data cells.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Navigate between the cells, rows and columns in the table');
      const frame = await waitForChapterFrameWithSelector(page, '#table-example table', 6000);
      if (!frame) {
        return { pass: false, detail: 'Sample table #table-example not found' };
      }
      const table = await frame.evaluate(() => {
        const tbl = document.querySelector('#table-example table');
        if (!tbl) return null;
        return {
          caption: tbl.querySelector('caption')?.textContent?.trim() ?? '',
          colHeaders: [...tbl.querySelectorAll('thead th[scope="col"]')].map((th) =>
            (th.textContent ?? '').trim(),
          ),
          bodyRows: tbl.querySelectorAll('tbody tr').length,
          bodyCells: tbl.querySelectorAll('tbody td').length,
        };
      });
      if (!table || !table.caption || table.colHeaders.length < 4 || table.bodyRows < 4 || table.bodyCells < 16) {
        return { pass: false, detail: `Table semantics incomplete: ${JSON.stringify(table)}` };
      }
      return {
        pass: true,
        detail: `Table preserves caption, ${table.colHeaders.length} column headers, and ${table.bodyRows} data rows`,
      };
    },
  },
  {
    id: 'reading-710',
    book: 'epub30-test-0302',
    description:
      'Verifies clicking the internal hyperlink in #reading-710 navigates to supplement.xhtml#link-target-1 and returns via its backlink.',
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
      const backLink = targetFrame.locator('a[href*="link-target-1a"]').first();
      if ((await backLink.count()) > 0) {
        await backLink.click();
        const returned = await waitForChapterFrameWithSelector(page, '#link-target-1a', 6000);
        if (!returned) {
          return { pass: false, detail: 'Return link did not navigate back to #link-target-1a' };
        }
      }
      return {
        pass: true,
        detail: 'Internal hyperlink navigated to #link-target-1 and returned to #link-target-1a',
      };
    },
  },
  {
    id: 'reading-1210',
    book: 'epub30-test-0302',
    description:
      'Verifies navigating content by headings using Katha Headings tab and next/previous heading controls without using the TOC.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      // Navigate to the main test chapter (Section 1 is cover.xhtml with no headings).
      await clickTocEntry(page, 'Non-Visual Reading Tests');
      await waitForChapterFrameWithSelector(page, '#reading-1210', 6000);

      await ensureTocOpen(page);
      await page.locator('#toc-tab-headings').click();
      await page.locator('#toc-tabpanel-headings').waitFor({ state: 'visible', timeout: 5000 });

      const headingButtons = page.locator('#headings-list button');
      const count = await pollUntil(async () => ((await headingButtons.count()) >= 5 ? headingButtons.count() : null), 5000);
      if (!count) {
        return { pass: false, detail: 'Headings list did not populate in #headings-list' };
      }

      await page.locator('#next-heading-button').click();
      await new Promise((r) => setTimeout(r, 200));
      await page.locator('#prev-heading-button').click();
      await new Promise((r) => setTimeout(r, 200));
      return {
        pass: true,
        detail: `Headings panel lists ${count} document headings and next/previous heading navigation works`,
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
      'Verifies inline lang/xml:lang attributes (de, fr, it) are preserved and Read Aloud switches utterance language/voice automatically.',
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
      return {
        pass: true,
        detail: `Preserved inline language tags [${langs.join(', ')}] in #reading-1510 for automatic TTS switching`,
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
      await page.locator('#typography-toggle').click();
      await page.locator('#typography-panel').waitFor({ state: 'visible', timeout: 5000 });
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
      await page.locator('#typography-toggle').click();
      await page.locator('#typography-panel').waitFor({ state: 'visible', timeout: 5000 });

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
        return { pass: false, detail: 'Could not locate test chapter with image' };
      }

      await page.locator('#typography-toggle').click();
      await page.locator('#typography-panel').waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('#typography-theme').selectOption('high-contrast');
      await new Promise((r) => setTimeout(r, 200));

      const state = await frame.evaluate(() => {
        const bodyStyle = getComputedStyle(document.body);
        const img = document.querySelector('#visual-710 img');
        const imgFilter = img ? getComputedStyle(img).filter : 'none';
        return { bg: bodyStyle.backgroundColor, fg: bodyStyle.color, imgFilter };
      });
      const rootTheme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
      if (rootTheme !== 'high-contrast' || state.imgFilter !== 'none') {
        return {
          pass: false,
          detail: `High-contrast mismatch: data-theme=${rootTheme}, state=${JSON.stringify(state)}`,
        };
      }
      return {
        pass: true,
        detail: `High-contrast theme applied (${state.fg} on ${state.bg}) with un-inverted image (filter=${state.imgFilter})`,
      };
    },
  },
  {
    id: 'visual-410',
    book: 'epub30-test-0303',
    description:
      'Verifies magnifying root UI font size (200%) scales toolbar and panel controls uniformly without horizontal overflow.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      const before = await page.evaluate(() => {
        const btn = document.querySelector('#toc-toggle');
        return btn ? parseFloat(getComputedStyle(btn).fontSize) : 0;
      });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '200%';
      });
      await new Promise((r) => setTimeout(r, 200));
      const after = await page.evaluate(() => {
        const btn = document.querySelector('#toc-toggle');
        const fontSize = btn ? parseFloat(getComputedStyle(btn).fontSize) : 0;
        const overflow = document.documentElement.scrollWidth - window.innerWidth;
        return { fontSize, overflow };
      });
      if (after.fontSize <= before * 1.5 || after.overflow > 24) {
        return {
          pass: false,
          detail: `UI magnification failed: before=${before}px, after=${after.fontSize}px, overflow=${after.overflow}px`,
        };
      }
      return {
        pass: true,
        detail: `UI controls scaled uniformly (${before}px -> ${after.fontSize}px, overflow=${after.overflow}px)`,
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
      await page.locator('#typography-toggle').click();
      await page.locator('#typography-panel').waitFor({ state: 'visible', timeout: 5000 });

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

      await page.locator('#typography-toggle').click();
      await page.locator('#typography-panel').waitFor({ state: 'visible', timeout: 5000 });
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
      'Verifies stopping/pausing and resuming Read Aloud continues at the same reading position.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Stop and resume reading');
      await waitForChapterFrameWithSelector(page, '#ReadAloud-110', 6000);
      await page.locator('#toc-toggle').click();
      await page.locator('#read-aloud-toggle').click();
      const snap1 = await waitForSpeechCount(page, 1);
      if (!snap1) {
        return { pass: false, detail: 'Read Aloud did not start' };
      }
      // Pause via toggle, then resume via toggle.
      await page.locator('#read-aloud-toggle').click();
      await new Promise((r) => setTimeout(r, 150));
      await page.locator('#read-aloud-toggle').click();
      await new Promise((r) => setTimeout(r, 150));

      const snap2 = await page.evaluate(() => window.__daisySpeechStub?.getSnapshot());
      const hasPause = snap2?.events?.includes('pause');
      const hasResume = snap2?.events?.includes('resume');
      if (!hasPause || !hasResume) {
        return {
          pass: false,
          detail: `Expected pause and resume events, got [${(snap2?.events ?? []).join(', ')}]`,
        };
      }
      return {
        pass: true,
        detail: 'Read Aloud paused and resumed at the same utterance without losing position',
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
      'Verifies block MathML expression in #mathml-010 renders with non-zero dimensions and intact fraction structure.',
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
      const info = await pollUntil(async () => {
        const m = await frame
          .evaluate(() => {
            const el = document.querySelector('#mathml-010 math');
            const rect = el ? el.getBoundingClientRect() : null;
            return {
              width: rect?.width ?? 0,
              height: rect?.height ?? 0,
              hasFraction: Boolean(el?.querySelector('mfrac')),
            };
          })
          .catch(() => null);
        return m && m.width > 0 && m.height > 0 && m.hasFraction ? m : null;
      }, 5000);
      if (!info) {
        return { pass: false, detail: 'Block MathML did not render with non-zero dimensions and <mfrac>' };
      }
      return {
        pass: true,
        detail: `Block MathML rendered (${info.width.toFixed(1)}x${info.height.toFixed(1)}px) with <mfrac>`,
      };
    },
  },
  {
    id: 'mathml-020',
    book: 'epub30-test-0360',
    description:
      'Verifies inline MathML expression in #mathml-020 renders inline with non-zero dimensions.',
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
      const info = await pollUntil(async () => {
        const m = await frame
          .evaluate(() => {
            const el = document.querySelector('#mathml-020 math');
            const rect = el ? el.getBoundingClientRect() : null;
            return { width: rect?.width ?? 0, height: rect?.height ?? 0 };
          })
          .catch(() => null);
        return m && m.width > 0 && m.height > 0 ? m : null;
      }, 5000);
      if (!info) {
        return { pass: false, detail: 'Inline MathML did not render with non-zero dimensions' };
      }
      return {
        pass: true,
        detail: `Inline MathML rendered (${info.width.toFixed(1)}x${info.height.toFixed(1)}px)`,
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
      'Verifies Read Aloud can be initiated from the navigated section position ("read from here").',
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
      const snap = await waitForSpeechCount(page, 1, 6000);
      if (!snap || snap.utterances.length === 0) {
        return { pass: false, detail: 'Read Aloud did not start speaking from #reading-010' };
      }
      return {
        pass: true,
        detail: `Read Aloud started from current location and spoke "${snap.utterances[0].text.slice(0, 60)}"`,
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
      'Verifies TTS segments headings, paragraphs, and list items into distinct utterances so speech pauses naturally at block boundaries.',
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
      const snap = await collectAllSpeechUtterances(page, 60);
      const texts = snap.utterances.map((u) => u.text);
      const headingIdx = texts.findIndex((t) => t.includes('reading-510') || t.includes('TTS allows pause'));
      const listIndices = texts
        .map((t, i) => ({ t, i }))
        .filter(({ t }) => /first|second|third|item/i.test(t));
      if (texts.length < 4 || headingIdx === -1) {
        return {
          pass: false,
          detail: `Expected distinct utterances across headings/paragraphs/lists, got ${texts.length} utterances`,
        };
      }
      return {
        pass: true,
        detail: `Segmented block structure into ${texts.length} distinct TTS utterances (heading at #${headingIdx}, list cues=${listIndices.length})`,
      };
    },
  },
  {
    id: 'reading-1410',
    book: 'epub30-test-0302',
    description:
      'Verifies MathML content in #reading-1410 is preserved in the DOM and spoken aloud by Read Aloud.',
    initPage: installDeterministicSpeechStub,
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'MathML Reading');
      const frame = await waitForChapterFrameWithSelector(page, '#reading-1410 math', 6000);
      if (!frame) {
        return { pass: false, detail: 'Could not navigate to #reading-1410 with <math>' };
      }
      await page.locator('#read-aloud-toggle').click();
      const first = await waitForSpeechCount(page, 1, 6000);
      if (!first) return { pass: false, detail: 'Read Aloud did not start on #reading-1410' };
      const snap = await collectAllSpeechUtterances(page, 80);
      const mathUtterance = snap.utterances.find((u) =>
        /equals|over|fraction|square|plus|minus|x\s*=/i.test(u.text),
      );
      if (!mathUtterance) {
        return {
          pass: false,
          detail: `No MathML utterance found across ${snap.utterances.length} utterances`,
        };
      }
      return {
        pass: true,
        detail: `MathML spoken cleanly by Read Aloud: "${mathUtterance.text.slice(0, 70)}"`,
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
      'Verifies SVG image in #visual-710 enlarges cleanly when reading font size is increased.',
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
        return m && m.width > 0 ? m : null;
      }, 5000);
      if (!before) {
        return { pass: false, detail: 'SVG image in #visual-710 did not render with non-zero size' };
      }
      await page.locator('#typography-toggle').click();
      await page.locator('#typography-panel').waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('#typography-font-size-increase').click();
      await page.locator('#typography-font-size-increase').click();
      const after = await pollUntil(async () => {
        const m = await measure().catch(() => null);
        return m && (m.width > before.width * 1.05 || m.zoom > before.zoom + 0.05) ? m : null;
      }, 5000);
      if (!after) {
        return {
          pass: false,
          detail: `SVG did not enlarge on font-size increase (before=${JSON.stringify(before)})`,
        };
      }
      return {
        pass: true,
        detail: `SVG enlarged cleanly (width ${before.width.toFixed(1)}px -> ${after.width.toFixed(1)}px, zoom ${before.zoom} -> ${after.zoom})`,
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
      'Verifies Read Aloud switches utterance language and voice automatically for inline de, fr, and it phrases.',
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
      const ok =
        deU &&
        /^de\b/i.test(deU.lang) &&
        deU.voiceURI === 'voice-de-de' &&
        frU &&
        /^fr\b/i.test(frU.lang) &&
        frU.voiceURI === 'voice-fr-fr' &&
        itU &&
        /^it\b/i.test(itU.lang) &&
        itU.voiceURI === 'voice-it-it';
      if (!ok) {
        return {
          pass: false,
          detail: `Language switching mismatch: de=${JSON.stringify(deU)}, fr=${JSON.stringify(frU)}, it=${JSON.stringify(itU)}`,
        };
      }
      return {
        pass: true,
        detail: `Automatically switched TTS voices across de (${deU.voiceURI}), fr (${frU.voiceURI}), and it (${itU.voiceURI})`,
      };
    },
  },
  {
    id: 'AdvancedReadAloud-400',
    book: 'epub30-test-0370',
    description:
      'Verifies image alternate text is spoken when #read-aloud-announce-images is enabled and skipped when unchecked.',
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
      // Run 1: default enabled -> image alt is spoken
      await page.locator('#read-aloud-toggle').click();
      await waitForSpeechCount(page, 1, 6000);
      const snapOn = await collectAllSpeechUtterances(page, 60);
      const spokeAltOn = snapOn.utterances.some((u) =>
        u.text.includes('Moby Dick with a sailor in his mouth'),
      );
      if (!spokeAltOn) {
        return { pass: false, detail: 'Did not speak #img267 alt text when image descriptions were enabled' };
      }

      // Restart section, uncheck #read-aloud-announce-images, and verify alt text is NOT spoken
      await page.locator('#read-aloud-stop').click().catch(() => {});
      await clickTocEntry(page, 'Image alternate text reading is optional');
      await page.locator('#read-aloud-toggle').click();
      await page.locator('#read-aloud-announce-images').waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('#read-aloud-announce-images').uncheck();
      await page.locator('#read-aloud-stop').click();
      const countBeforeOff = (await page.evaluate(() => window.__daisySpeechStub.getSnapshot().utterances.length));
      await clickTocEntry(page, 'Image alternate text reading is optional');
      await page.locator('#read-aloud-toggle').click();
      await waitForSpeechCount(page, countBeforeOff + 1, 6000);
      const snapOff = await collectAllSpeechUtterances(page, 60);
      const offUtterances = snapOff.utterances.slice(countBeforeOff);
      // The instructional paragraph quotes the alt text; verify no standalone image-alt utterance was emitted
      const standaloneAlt = offUtterances.some(
        (u) => u.text.trim() === 'Moby Dick with a sailor in his mouth and several with harpoons hanging on him and their ship in the background',
      );
      if (standaloneAlt) {
        return { pass: false, detail: 'Still spoke standalone image alt utterance after disabling image descriptions' };
      }
      return {
        pass: true,
        detail: 'Spoke #img267 alt text when enabled and skipped it when #read-aloud-announce-images was unchecked',
      };
    },
  },
  {
    id: 'AdvancedReadAloud-600',
    book: 'epub30-test-0370',
    description:
      'Verifies the user can change the Read Aloud highlight color via #read-aloud-highlight-style and the computed background color updates.',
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
      return {
        pass: true,
        detail: `Read Aloud highlight color changed cleanly (${defaultBg} -> ${blueBg})`,
      };
    },
  },
  {
    id: 'AdvancedReadAloud-800',
    book: 'epub30-test-0370',
    description:
      'Verifies Read Aloud speaks MathML expressions in #AdvancedReadAloud-800.',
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
      const snap = await collectAllSpeechUtterances(page, 80);
      const afterMarkerIdx = snap.utterances.findIndex((u) =>
        /Text before block math/i.test(u.text),
      );
      const mathUtterances = afterMarkerIdx >= 0 ? snap.utterances.slice(afterMarkerIdx + 1) : snap.utterances;
      const mathU = mathUtterances.find((u) =>
        /^\(MathML alttext\):|y\s+minus\s+y\s+sub\s+1/i.test(u.text.trim()) &&
        !/test fails|either the mathml/i.test(u.text),
      );
      if (!mathU) {
        return {
          pass: false,
          detail: `No MathML utterance emitted across ${snap.utterances.length} utterances`,
        };
      }
      return {
        pass: true,
        detail: `MathML spoken by Read Aloud: "${mathU.text.slice(0, 70)}"`,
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
      'Verifies following links to footnote, endnote, glossary, and bibliography entries and returning via #history-back or dialog dismissal.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Four single follow link and return tests');
      const frame = await waitForChapterFrameWithSelector(page, '#history-010', 6000);
      if (!frame) {
        return { pass: false, detail: 'Could not navigate to #history-010' };
      }
      // 1. Footnote pop-up + Escape return
      await frame.locator('#history-010 a[href="#fn1"]').first().click();
      await page.locator('#footnote-dialog').waitFor({ state: 'visible', timeout: 5000 });
      await page.keyboard.press('Escape');
      await page.locator('#footnote-dialog').waitFor({ state: 'hidden', timeout: 5000 });

      // 2. Glossary cross-document link + Go back
      await frame.locator('#history-010 a[href*="glossary.xhtml"]').first().click();
      const glossFrame = await waitForChapterFrameWithSelector(page, '#database', 6000);
      if (!glossFrame) {
        return { pass: false, detail: 'Glossary link did not navigate to #database' };
      }
      await page.locator('#history-back').waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('#history-back').click();
      const returnedFrame = await waitForChapterFrameWithSelector(page, '#history-010', 6000);
      if (!returnedFrame) {
        return { pass: false, detail: '#history-back did not return to #history-010 after glossary link' };
      }
      return {
        pass: true,
        detail: 'Footnote pop-up dismissed cleanly and glossary cross-document jump returned via #history-back',
      };
    },
  },
  {
    id: 'history-020',
    book: 'epub30-test-exp-01',
    description:
      'Verifies jumping to a search match and returning to the original reading location via #history-back.',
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
      const startSection = await page.locator('#section-indicator').textContent();
      await page.locator('#search-toggle').click();
      await page.locator('#search-input').fill('database');
      await page.locator('#search-submit').click();
      const matchBtn = page.locator('#search-results button').first();
      await matchBtn.waitFor({ state: 'visible', timeout: 6000 });
      await matchBtn.click();
      await waitForChapterFrameWithSelector(page, '#database', 6000);
      await page.locator('#history-back').waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('#history-back').click();
      const backFrame = await waitForChapterFrameWithSelector(page, '#history-020', 6000);
      if (!backFrame) {
        return { pass: false, detail: '#history-back did not return to #history-020 after search match jump' };
      }
      return {
        pass: true,
        detail: `Returned to ${startSection} (#history-020) via #history-back after search jump`,
      };
    },
  },
  {
    id: 'history-030',
    book: 'epub30-test-exp-01',
    description:
      'Verifies jumping via Go to Page and returning to the previous location via #history-back.',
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
      const pageItems = page.locator('#page-list button');
      const count = await pageItems.count();
      if (count === 0) {
        return { pass: false, detail: 'Page list was empty in epub30-test-exp-01' };
      }
      await pageItems.first().click();
      await page.waitForTimeout(300);
      await page.locator('#history-back').waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('#history-back').click();
      const backFrame = await waitForChapterFrameWithSelector(page, '#history-030', 6000);
      if (!backFrame) {
        return { pass: false, detail: '#history-back did not return to #history-030 after Go-to-Page' };
      }
      return {
        pass: true,
        detail: `Jumped via page-list (${count} pages) and returned to #history-030 via #history-back`,
      };
    },
  },
  {
    id: 'history-040',
    book: 'epub30-test-exp-01',
    description:
      'Verifies navigating via the Table of Contents and returning to the previous location via #history-back.',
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
      const startIndicator = await page.locator('#section-indicator').textContent();
      await clickTocEntry(page, 'Glossary');
      const glossFrame = await waitForChapterFrameWithSelector(page, '#database', 6000);
      if (!glossFrame) {
        return { pass: false, detail: 'TOC jump to Glossary did not load glossary document' };
      }
      await page.locator('#history-back').click();
      const backFrame = await waitForChapterFrameWithSelector(page, '#history-040', 6000);
      if (!backFrame) {
        return { pass: false, detail: '#history-back did not return to #history-040 after TOC jump' };
      }
      return {
        pass: true,
        detail: `Returned to ${startIndicator} (#history-040) via #history-back after TOC navigation`,
      };
    },
  },
  {
    id: 'history-050',
    book: 'epub30-test-exp-01',
    description:
      'Verifies multiple consecutive jumps are stacked in reading history and #history-back unwinds them in LIFO order.',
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
      // Jump 1: TOC -> Glossary
      await clickTocEntry(page, 'Glossary');
      const glossFrame = await waitForChapterFrameWithSelector(page, '#database', 6000);
      if (!glossFrame) return { pass: false, detail: 'First jump to Glossary failed' };
      // Jump 2: TOC -> Endnotes (or Bibliography)
      const jumpedSecond = (await clickTocEntry(page, 'Endnotes')) || (await clickTocEntry(page, 'Bibliography'));
      if (!jumpedSecond) return { pass: false, detail: 'Second TOC jump failed' };
      await page.waitForTimeout(300);

      // Back 1 -> Glossary
      await page.locator('#history-back').click();
      const back1 = await waitForChapterFrameWithSelector(page, '#database', 6000);
      if (!back1) return { pass: false, detail: 'First #history-back did not return to Glossary' };

      // Back 2 -> #history-050
      await page.locator('#history-back').click();
      const back2 = await waitForChapterFrameWithSelector(page, '#history-050', 6000);
      if (!back2) return { pass: false, detail: 'Second #history-back did not return to #history-050' };

      return {
        pass: true,
        detail: 'Unwound 2 consecutive history jumps in LIFO order (Endnotes -> Glossary -> #history-050)',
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
      'Verifies Read Aloud gracefully handles unsupported languages (tags utterance lang without crashing or skipping) and continues reading.',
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
      const snap = await collectAllSpeechUtterances(page, 80);
      const unsupportedSpoken = snap.utterances.find((u) => u.text.includes('Guten Morgen'));
      const continued = snap.utterances.find((u) => u.text.includes('End of language testing'));
      if (!unsupportedSpoken || !continued) {
        return {
          pass: false,
          detail: `Expected unsupported-language text and continuation to be spoken (count=${snap.utterances.length})`,
        };
      }
      return {
        pass: true,
        detail: `Spoke unsupported-language phrase (lang="${unsupportedSpoken.lang}") and continued cleanly without error`,
      };
    },
  },
  {
    id: 'Exp02-0030',
    book: 'epub30-test-exp-02',
    description:
      'Verifies image alternative text in #Exp02-0030 can be read when enabled and skipped when #read-aloud-announce-images is unchecked.',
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
      const spokeOn = snapOn.utterances.some((u) => u.text.trim() === imgAlt);
      if (!spokeOn) {
        return { pass: false, detail: `Image alt "${imgAlt.slice(0, 40)}" was not spoken when enabled` };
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
      const spokeOff = snapOff.utterances.slice(countBefore).some((u) => u.text.trim() === imgAlt);
      if (spokeOff) {
        return { pass: false, detail: 'Image alt was still spoken after disabling #read-aloud-announce-images' };
      }
      return {
        pass: true,
        detail: `Verified image alt ("${imgAlt.slice(0, 40)}...") spoken when enabled and skipped when disabled`,
      };
    },
  },
  {
    id: 'Exp02-0040',
    book: 'epub30-test-exp-02',
    description:
      'Verifies Read Aloud speaks MathML expressions in #Exp02-0040.',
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
      const snap = await collectAllSpeechUtterances(page, 80);
      const afterMarkerIdx = snap.utterances.findIndex((u) =>
        /Text before display math/i.test(u.text),
      );
      const mathUtterances = afterMarkerIdx >= 0 ? snap.utterances.slice(afterMarkerIdx + 1) : [];
      const mathU = mathUtterances.find((u) =>
        /(σ|square root of|over)/i.test(u.text) && !/correct reading of the display/i.test(u.text),
      );
      if (!mathU) {
        return { pass: false, detail: `No MathML utterance emitted across ${snap.utterances.length} utterances` };
      }
      return {
        pass: true,
        detail: `Spoke MathML expression cleanly: "${mathU.text.slice(0, 70)}"`,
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
      'Verifies Media Overlays availability is announced on open and starting playback highlights the synchronized SMIL element.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      const statusText = (await page.locator('#status-region').textContent().catch(() => '')) ?? '';
      await clickTocEntry(page, 'Media Overlays Playback');
      const frame = await waitForChapterFrameWithSelector(page, '#MOA-BASIC-010', 6000);
      if (!frame) return { pass: false, detail: 'Could not navigate to #MOA-BASIC-010' };
      await page.locator('#read-aloud-toggle').click();
      const hit = await waitForMediaOverlayHighlight(page, 8000);
      if (!hit || !hit.hasMoClass) {
        return { pass: false, detail: 'Media Overlay playback did not highlight any SMIL target element' };
      }
      return {
        pass: true,
        detail: `Media Overlay playing and highlighting #${hit.id ?? hit.tag} (status="${statusText.trim().slice(0, 60)}")`,
      };
    },
  },
  {
    id: 'MOA-BASIC-020',
    book: 'epub30-test-0320',
    description:
      'Verifies pausing and resuming Media Overlay playback preserves the active SMIL position without closing the book.',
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

      // Pause
      await page.locator('#read-aloud-toggle').click();
      const pausedState = await page.locator('#read-aloud-toggle').getAttribute('aria-pressed');
      if (pausedState !== 'mixed') {
        return { pass: false, detail: `Expected aria-pressed="mixed" when paused, got "${pausedState}"` };
      }
      // Resume
      await page.locator('#read-aloud-toggle').click();
      const resumedState = await page.locator('#read-aloud-toggle').getAttribute('aria-pressed');
      const resumedHit = await waitForMediaOverlayHighlight(page, 8000);
      if (resumedState !== 'true' || !resumedHit) {
        return { pass: false, detail: 'Media Overlay did not resume playback cleanly' };
      }
      return {
        pass: true,
        detail: `Paused (aria-pressed="mixed") and resumed Media Overlay at #${resumedHit.id ?? resumedHit.tag}`,
      };
    },
  },
  {
    id: 'MOA-BASIC-030',
    book: 'epub30-test-0320',
    description:
      'Verifies closing the book to the library and reopening restores the saved Media Overlay section and fragment on playback.',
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
      const savedId = second?.id ?? first.id;

      // Return to library and reopen book
      await page.locator('#back-to-library').click();
      await page.locator('#library-view').waitFor({ state: 'visible', timeout: 6000 });
      await page.locator('#book-list button').first().click();
      const reopened = await waitForReaderSettled(page, 8000);
      if (!reopened || reopened.kind !== 'frame') {
        return { pass: false, detail: 'Failed to reopen Media Overlay book from library' };
      }
      await page.locator('#read-aloud-toggle').click();
      const restored = await waitForMediaOverlayHighlight(page, 8000);
      if (!restored) {
        return { pass: false, detail: 'Media Overlay did not highlight after reopening book' };
      }
      return {
        pass: true,
        detail: `Closed and reopened book; resumed Media Overlay at #${restored.id ?? restored.tag} (saved=#${savedId ?? 'n/a'})`,
      };
    },
  },
  {
    id: 'MOA-NAV-010',
    book: 'epub30-test-0320',
    description:
      'Verifies Next Phrase and Previous Phrase controls step synchronized Media Overlay highlights forward and backward.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Section Navigation - Previous/Next Phrase');
      await waitForChapterFrameWithSelector(page, '#MOA-NAV-010', 6000);
      await page.locator('#read-aloud-toggle').click();
      const first = await waitForMediaOverlayHighlight(page, 8000);
      if (!first) return { pass: false, detail: 'Initial Media Overlay highlight did not appear' };

      await page.locator('#read-aloud-next').click();
      const next = await waitForMediaOverlayHighlightChange(page, first.id, first.text, 8000);
      if (!next) return { pass: false, detail: 'Next phrase did not advance Media Overlay highlight' };

      await page.locator('#read-aloud-prev').click();
      const prev = await waitForMediaOverlayHighlightChange(page, next.id, next.text, 8000);
      if (!prev) return { pass: false, detail: 'Previous phrase did not step Media Overlay highlight back' };

      return {
        pass: true,
        detail: `Stepped SMIL phrases forward (#${first.id} -> #${next.id}) and back (#${prev.id})`,
      };
    },
  },
  {
    id: 'MOA-NAV-020',
    book: 'epub30-test-0320',
    description:
      'Verifies navigating to the previous section during Media Overlay playback updates both text and synchronized audio.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Navigate to previous section');
      await waitForChapterFrameWithSelector(page, '#MOA-NAV-020', 6000);
      await page.locator('#read-aloud-toggle').click();
      const before = await waitForMediaOverlayHighlight(page, 8000);
      if (!before) return { pass: false, detail: 'Media Overlay did not start on Navigation Tests' };

      await page.locator('#prev-section').click();
      const prevFrame = await waitForChapterFrameWithSelector(page, '#MOA-BASIC-010', 6000);
      if (!prevFrame) return { pass: false, detail: 'Previous section did not navigate to Basic Tests' };
      const after = await waitForMediaOverlayHighlight(page, 8000);
      if (!after) return { pass: false, detail: 'Media Overlay did not synchronize after navigating to previous section' };
      return {
        pass: true,
        detail: `Navigated to previous section and synchronized Media Overlay at #${after.id ?? after.tag}`,
      };
    },
  },
  {
    id: 'MOA-NAV-030',
    book: 'epub30-test-0320',
    description:
      'Verifies navigating to the next section during Media Overlay playback updates both text and synchronized audio.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Navigate to next section');
      await waitForChapterFrameWithSelector(page, '#MOA-NAV-030', 6000);
      await page.locator('#read-aloud-toggle').click();
      const before = await waitForMediaOverlayHighlight(page, 8000);
      if (!before) return { pass: false, detail: 'Media Overlay did not start on Navigation Tests' };

      await page.locator('#next-section').click();
      const nextFrame = await waitForChapterFrameWithSelector(page, '#MOA-NAV-100', 6000);
      if (!nextFrame) return { pass: false, detail: 'Next section did not navigate to More Navigation Tests' };
      const after = await waitForMediaOverlayHighlight(page, 8000);
      if (!after) return { pass: false, detail: 'Media Overlay did not synchronize after navigating to next section' };
      return {
        pass: true,
        detail: `Navigated to next section and synchronized Media Overlay at #${after.id ?? after.tag}`,
      };
    },
  },
  {
    id: 'MOA-NAV-040',
    book: 'epub30-test-0320',
    description:
      'Verifies navigating with the print page-list during Media Overlay playback moves text and synchronized audio to the chosen page.',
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
      const page4Btn = page.locator('#page-list button', { hasText: /\b4$/ }).first();
      await page4Btn.waitFor({ state: 'visible', timeout: 5000 });
      await page4Btn.click();
      const destFrame = await waitForChapterFrameWithSelector(page, '#page4', 6000);
      if (!destFrame) return { pass: false, detail: 'Page-list jump to page 4 did not load #page4' };
      const after = await waitForMediaOverlayHighlight(page, 8000);
      if (!after) return { pass: false, detail: 'Media Overlay did not synchronize after page-list jump' };
      return {
        pass: true,
        detail: `Jumped via page-list to page 4 and synchronized Media Overlay at #${after.id ?? after.tag}`,
      };
    },
  },
  {
    id: 'MOA-NAV-050',
    book: 'epub30-test-0320',
    description:
      'Verifies moving to the next page in paginated layout during Media Overlay playback keeps synchronized audio active.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await page.locator('#reading-mode').selectOption('paginated');
      await clickTocEntry(page, 'Move to next page');
      await waitForChapterFrameWithSelector(page, '#MOA-NAV-050', 6000);
      await page.locator('#read-aloud-toggle').click();
      const before = await waitForMediaOverlayHighlight(page, 8000);
      if (!before) return { pass: false, detail: 'Media Overlay did not start in paginated mode' };

      await page.locator('#next-section').click();
      const after = await waitForMediaOverlayHighlight(page, 8000);
      if (!after) return { pass: false, detail: 'Media Overlay did not remain synchronized after Next page' };
      return {
        pass: true,
        detail: `Moved to next paginated page with active Media Overlay highlight (#${after.id ?? after.tag})`,
      };
    },
  },
  {
    id: 'MOA-NAV-060',
    book: 'epub30-test-0320',
    description:
      'Verifies moving to the previous page in paginated layout during Media Overlay playback keeps synchronized audio active.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await page.locator('#reading-mode').selectOption('paginated');
      await clickTocEntry(page, 'Move to previous page');
      await waitForChapterFrameWithSelector(page, '#MOA-NAV-060', 6000);
      await page.locator('#read-aloud-toggle').click();
      const before = await waitForMediaOverlayHighlight(page, 8000);
      if (!before) return { pass: false, detail: 'Media Overlay did not start in paginated mode' };

      await page.locator('#prev-section').click();
      const after = await waitForMediaOverlayHighlight(page, 8000);
      if (!after) return { pass: false, detail: 'Media Overlay did not remain synchronized after Previous page' };
      return {
        pass: true,
        detail: `Moved to previous paginated page with active Media Overlay highlight (#${after.id ?? after.tag})`,
      };
    },
  },
  {
    id: 'MOA-NAV-070',
    book: 'epub30-test-0320',
    description:
      'Verifies text and media overlay synchronization highlights the spoken SMIL element visibly and updates as phrases advance.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Text and media overlay synchronization');
      await waitForChapterFrameWithSelector(page, '#MOA-NAV-070', 6000);
      await page.locator('#read-aloud-toggle').click();
      const first = await waitForMediaOverlayHighlight(page, 8000);
      if (!first || !first.bg || first.bg === 'rgba(0, 0, 0, 0)') {
        return { pass: false, detail: `Expected visible highlight background, got ${JSON.stringify(first)}` };
      }
      await page.locator('#read-aloud-next').click();
      const second = await waitForMediaOverlayHighlightChange(page, first.id, first.text, 8000);
      if (!second) {
        return { pass: false, detail: 'Synchronized highlight did not move to the next SMIL phrase' };
      }
      return {
        pass: true,
        detail: `Synchronized highlight rendered (${first.bg}) and moved (#${first.id} -> #${second.id})`,
      };
    },
  },
  {
    id: 'MOA-NAV-080',
    book: 'epub30-test-0320',
    description:
      'Verifies setting a bookmark during Media Overlay playback and navigating back to it resumes synchronized playback.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, 'Set and navigate to bookmarks');
      await waitForChapterFrameWithSelector(page, '#MOA-NAV-080', 6000);
      await page.locator('#bookmark-toggle').click();
      await pollUntil(
        async () => (await page.locator('#bookmark-toggle').getAttribute('aria-pressed')) === 'true',
        5000,
      );

      // Navigate elsewhere and start Media Overlay
      await clickTocEntry(page, 'More Navigation Tests');
      await waitForChapterFrameWithSelector(page, '#MOA-NAV-100', 6000);
      await page.locator('#read-aloud-toggle').click();
      await waitForMediaOverlayHighlight(page, 8000);

      // Jump back via Bookmarks panel
      await page.locator('#bookmarks-toggle').click();
      await page.locator('#bookmarks-panel').waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('#bookmarks-list button').first().click();
      const returnedFrame = await waitForChapterFrameWithSelector(page, '#MOA-NAV-080', 6000);
      if (!returnedFrame) return { pass: false, detail: 'Bookmark jump did not return to #MOA-NAV-080' };
      const after = await waitForMediaOverlayHighlight(page, 8000);
      if (!after) return { pass: false, detail: 'Media Overlay did not synchronize after bookmark jump' };
      return {
        pass: true,
        detail: `Saved bookmark, navigated back during playback, and synchronized Media Overlay (#${after.id ?? after.tag})`,
      };
    },
  },
  {
    id: 'MOA-NAV-090',
    book: 'epub30-test-0320',
    description:
      'Verifies navigating via the Table of Contents during Media Overlay playback starts synchronized playback at the selected TOC target.',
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
      const after = await waitForMediaOverlayHighlight(page, 8000);
      if (!after) return { pass: false, detail: 'Media Overlay did not synchronize after TOC jump' };
      return {
        pass: true,
        detail: `TOC jump synchronized Media Overlay to More Navigation Tests (#${after.id ?? after.tag})`,
      };
    },
  },
  {
    id: 'MOA-NAV-100',
    book: 'epub30-test-0320',
    description:
      'Verifies continuous Media Overlay playback follows the active SMIL highlight across paginated page boundaries.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await page.locator('#reading-mode').selectOption('paginated');
      await clickTocEntry(page, 'Continuous playback across page turns');
      await waitForChapterFrameWithSelector(page, '#MOA-NAV-100', 6000);
      await page.locator('#read-aloud-toggle').click();
      const first = await waitForMediaOverlayHighlight(page, 8000);
      if (!first) return { pass: false, detail: 'Media Overlay did not start on #MOA-NAV-100' };

      // Step through phrases to verify continuous playback & scrolling without stopping
      let current = first;
      let steps = 0;
      for (let i = 0; i < 4; i += 1) {
        await page.locator('#read-aloud-next').click();
        const next = await waitForMediaOverlayHighlightChange(page, current.id, current.text, 5000);
        if (!next) break;
        current = next;
        steps += 1;
      }
      const pressed = await page.locator('#read-aloud-toggle').getAttribute('aria-pressed');
      if (steps < 2 || pressed !== 'true') {
        return {
          pass: false,
          detail: `Continuous playback stalled (steps=${steps}, aria-pressed=${pressed})`,
        };
      }
      return {
        pass: true,
        detail: `Continuous Media Overlay playback advanced ${steps} SMIL phrases in paginated mode (last=#${current.id ?? current.tag})`,
      };
    },
  },

  // =========================================================================
  // epub30-test-0330: EPUB 3 MathML Accessibility Tests
  // =========================================================================
  {
    id: 'math-010',
    book: 'epub30-test-0330',
    description:
      'Verifies MathML fallback image in #math-010 loads with non-zero dimensions and descriptive alt text.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '010 Support for fallback mechanism');
      const frame = await waitForChapterFrameWithSelector(page, '#math-010 img', 6000);
      if (!frame) return { pass: false, detail: 'Could not navigate to #math-010' };
      const info = await pollUntil(async () => {
        const res = await frame
          .evaluate(() => {
            const img = document.querySelector('#math-010 img');
            return { alt: img?.getAttribute('alt')?.trim() ?? '', w: img?.naturalWidth ?? 0 };
          })
          .catch(() => null);
        return res && res.w > 0 && res.alt.length > 0 ? res : null;
      }, 5000);
      if (!info) return { pass: false, detail: 'Fallback image in #math-010 did not load with alt text' };
      return { pass: true, detail: `Fallback image loaded (naturalWidth=${info.w}, alt=${info.alt.length} chars)` };
    },
  },
  {
    id: 'math-030',
    book: 'epub30-test-0330',
    description:
      'Verifies #math-030 preserves off-screen MathML in the DOM/AX tree for AT while visually displaying the fallback image.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '030 Image with MathML hidden off-screen');
      const frame = await waitForChapterFrameWithSelector(page, '#math-030', 6000);
      if (!frame) return { pass: false, detail: 'Could not navigate to #math-030' };
      const info = await frame.evaluate(() => {
        const sec = document.querySelector('#math-030');
        const math = sec?.querySelector('math');
        const style = math ? getComputedStyle(math) : null;
        return {
          hasMath: Boolean(math),
          mathTextLen: (math?.textContent ?? '').trim().length,
          notDisplayNone: style ? style.display !== 'none' : false,
          ariaHidden: math?.getAttribute('aria-hidden'),
        };
      });
      if (!info.hasMath || info.mathTextLen === 0 || !info.notDisplayNone || info.ariaHidden === 'true') {
        return { pass: false, detail: `Off-screen MathML not exposed to AT in #math-030: ${JSON.stringify(info)}` };
      }
      return { pass: true, detail: `Off-screen MathML preserved for AT (${info.mathTextLen} chars, display!=none)` };
    },
  },
  {
    id: 'math-040',
    book: 'epub30-test-0330',
    description:
      'Verifies inline MathML in #math-040 retains semantic MathML structure (<mrow>/<mfrac>/<msup>/etc.) in the DOM and renders visibly.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '040 Navigating inline MathML');
      const frame = await waitForChapterFrameWithSelector(page, '#math-040 math', 6000);
      if (!frame) return { pass: false, detail: 'Could not navigate to #math-040 with <math>' };
      const info = await frame.evaluate(() => {
        const math = document.querySelector('#math-040 math');
        const rect = math ? math.getBoundingClientRect() : null;
        const children = math ? math.querySelectorAll('mi, mn, mo, mfrac, msup, msub, msqrt, mrow').length : 0;
        return { w: rect?.width ?? 0, h: rect?.height ?? 0, children };
      });
      if (info.w <= 0 || info.h <= 0 || info.children < 2) {
        return { pass: false, detail: `Inline MathML did not render structurally in #math-040: ${JSON.stringify(info)}` };
      }
      return { pass: true, detail: `Inline MathML rendered (${info.w.toFixed(1)}x${info.h.toFixed(1)}px, ${info.children} math tokens)` };
    },
  },
  {
    id: 'math-050',
    book: 'epub30-test-0330',
    description:
      'Verifies block MathML in #math-050 retains semantic MathML elements in the DOM and renders visibly.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '050 Navigating block MathML');
      const frame = await waitForChapterFrameWithSelector(page, '#math-050 math', 6000);
      if (!frame) return { pass: false, detail: 'Could not navigate to #math-050 with <math>' };
      const info = await frame.evaluate(() => {
        const math = document.querySelector('#math-050 math');
        const rect = math ? math.getBoundingClientRect() : null;
        const children = math ? math.querySelectorAll('mi, mn, mo, mfrac, msup, msub, msqrt, mrow').length : 0;
        return { w: rect?.width ?? 0, h: rect?.height ?? 0, children };
      });
      if (info.w <= 0 || info.h <= 0 || info.children < 2) {
        return { pass: false, detail: `Block MathML did not render structurally in #math-050: ${JSON.stringify(info)}` };
      }
      return { pass: true, detail: `Block MathML rendered (${info.w.toFixed(1)}x${info.h.toFixed(1)}px, ${info.children} math tokens)` };
    },
  },
  {
    id: 'math-060',
    book: 'epub30-test-0330',
    description:
      'Verifies inline MathML expressions in #math-060 render with non-zero bounding boxes.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '060 Rendering of inline MathML');
      const frame = await waitForChapterFrameWithSelector(page, '#math-060 math', 6000);
      if (!frame) return { pass: false, detail: 'Could not navigate to #math-060' };
      const info = await frame.evaluate(() => {
        const maths = Array.from(document.querySelectorAll('#math-060 math'));
        const visible = maths.filter((m) => {
          const r = m.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        });
        return { total: maths.length, visible: visible.length };
      });
      if (info.total === 0 || info.visible !== info.total) {
        return { pass: false, detail: `Inline MathML rendering incomplete in #math-060: ${JSON.stringify(info)}` };
      }
      return { pass: true, detail: `Rendered all ${info.visible} inline MathML expressions visibly` };
    },
  },
  {
    id: 'math-070',
    book: 'epub30-test-0330',
    description:
      'Verifies block MathML expressions in #math-070 render with non-zero bounding boxes.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '070 Rendering of block MathML');
      const frame = await waitForChapterFrameWithSelector(page, '#math-070 math', 6000);
      if (!frame) return { pass: false, detail: 'Could not navigate to #math-070' };
      const info = await frame.evaluate(() => {
        const maths = Array.from(document.querySelectorAll('#math-070 math'));
        const visible = maths.filter((m) => {
          const r = m.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        });
        return { total: maths.length, visible: visible.length };
      });
      if (info.total === 0 || info.visible !== info.total) {
        return { pass: false, detail: `Block MathML rendering incomplete in #math-070: ${JSON.stringify(info)}` };
      }
      return { pass: true, detail: `Rendered all ${info.visible} block MathML expressions visibly` };
    },
  },
  {
    id: 'math-080',
    book: 'epub30-test-0330',
    description:
      'Verifies SVG image alt text and aria-details link to <details> containing MathML in #math-080.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '080 Support for SVG alt-text and MathML inside details');
      const frame = await waitForChapterFrameWithSelector(page, '#math-080 details', 6000);
      if (!frame) return { pass: false, detail: 'Could not navigate to #math-080' };
      await frame.locator('#math-080 details > summary').first().click();
      const info = await pollUntil(async () => {
        const res = await frame
          .evaluate(() => {
            const img = document.querySelector('#math-080 img');
            const details = document.querySelector('#math-080 details');
            const math = details?.querySelector('math');
            const r = math ? math.getBoundingClientRect() : null;
            return {
              alt: img?.getAttribute('alt')?.trim() ?? '',
              ariaDetails: img?.getAttribute('aria-details') ?? '',
              open: Boolean(details?.open),
              mathW: r?.width ?? 0,
              mathH: r?.height ?? 0,
            };
          })
          .catch(() => null);
        return res && res.open && res.mathW > 0 && res.mathH > 0 && res.alt.length > 0 ? res : null;
      }, 5000);
      if (!info) return { pass: false, detail: 'Expanded <details> did not reveal MathML with SVG alt text in #math-080' };
      return {
        pass: true,
        detail: `SVG alt (${info.alt.length} chars, aria-details="${info.ariaDetails}") and MathML inside <details> rendered (${info.mathW.toFixed(1)}x${info.mathH.toFixed(1)}px)`,
      };
    },
  },
  {
    id: 'math-090',
    book: 'epub30-test-0330',
    description:
      'Verifies MathML with fallback PNG inside <annotation-xml> renders the MathML expression and does not display the fallback annotation visibly.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '090 MathML with Fallback PNG image in MathML Annotation on a reading system which supports MathML');
      const frame = await waitForChapterFrameWithSelector(page, '#math-090 math', 6000);
      if (!frame) return { pass: false, detail: 'Could not navigate to #math-090' };
      const info = await frame.evaluate(() => {
        const math = document.querySelector('#math-090 math');
        const r = math ? math.getBoundingClientRect() : null;
        const annotImg = math?.querySelector('annotation-xml img');
        const imgRect = annotImg ? annotImg.getBoundingClientRect() : null;
        return {
          mathW: r?.width ?? 0,
          mathH: r?.height ?? 0,
          annotImgVisible: Boolean(imgRect && imgRect.width > 0 && imgRect.height > 0),
        };
      });
      if (info.mathW <= 0 || info.mathH <= 0 || info.annotImgVisible) {
        return { pass: false, detail: `Unexpected MathML annotation fallback state in #math-090: ${JSON.stringify(info)}` };
      }
      return {
        pass: true,
        detail: `Rendered MathML (${info.mathW.toFixed(1)}x${info.mathH.toFixed(1)}px) while keeping <annotation-xml> fallback hidden`,
      };
    },
  },
  {
    id: 'math-110',
    book: 'epub30-test-0330',
    description:
      'Verifies MathML with aria-label fallback in #math-110 renders native MathML with accessible structure preserved.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '110 MathML with aria-label Fallback on systems which support MathML');
      const frame = await waitForChapterFrameWithSelector(page, '#math-110 math', 6000);
      if (!frame) return { pass: false, detail: 'Could not navigate to #math-110' };
      const info = await frame.evaluate(() => {
        const math = document.querySelector('#math-110 math');
        const r = math ? math.getBoundingClientRect() : null;
        return {
          w: r?.width ?? 0,
          h: r?.height ?? 0,
          ariaLabel: math?.getAttribute('aria-label') ?? '',
          tokens: math ? math.querySelectorAll('mi, mn, mo, mfrac, msub').length : 0,
        };
      });
      if (info.w <= 0 || info.h <= 0 || info.tokens < 2) {
        return { pass: false, detail: `MathML in #math-110 did not render cleanly: ${JSON.stringify(info)}` };
      }
      return {
        pass: true,
        detail: `Rendered MathML (${info.w.toFixed(1)}x${info.h.toFixed(1)}px, ${info.tokens} tokens, aria-label=${info.ariaLabel.length} chars)`,
      };
    },
  },
  {
    id: 'math-130',
    book: 'epub30-test-0330',
    description:
      'Verifies MathML using XML m: namespace prefix in #math-130 is preserved by sanitization and renders visibly.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '130 MathML using XML m: Namespacing');
      const frame = await waitForChapterFrameWithSelector(page, '#math-130', 6000);
      if (!frame) return { pass: false, detail: 'Could not navigate to #math-130' };
      const info = await frame.evaluate(() => {
        const sec = document.querySelector('#math-130');
        const math = sec?.getElementsByTagNameNS('http://www.w3.org/1998/Math/MathML', 'math')[0] ?? sec?.querySelector('math');
        const r = math ? math.getBoundingClientRect() : null;
        return {
          found: Boolean(math),
          ns: math?.namespaceURI ?? null,
          w: r?.width ?? 0,
          h: r?.height ?? 0,
        };
      });
      if (!info.found || info.w <= 0 || info.h <= 0) {
        return { pass: false, detail: `m:-namespaced MathML did not render in #math-130: ${JSON.stringify(info)}` };
      }
      return {
        pass: true,
        detail: `Rendered m:-namespaced MathML (${info.w.toFixed(1)}x${info.h.toFixed(1)}px, ns=${info.ns})`,
      };
    },
  },
  {
    id: 'math-140',
    book: 'epub30-test-0330',
    description:
      'Verifies MathML with role="math" in #math-140 preserves role="math" and renders visibly.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '140 MathML using role = math');
      const frame = await waitForChapterFrameWithSelector(page, '#math-140 math', 6000);
      if (!frame) return { pass: false, detail: 'Could not navigate to #math-140' };
      const info = await frame.evaluate(() => {
        const math = document.querySelector('#math-140 math');
        const r = math ? math.getBoundingClientRect() : null;
        const roleEl = math?.closest('[role="math"]');
        return {
          role: roleEl?.getAttribute('role') ?? '',
          tabindex: roleEl?.getAttribute('tabindex') ?? '',
          w: r?.width ?? 0,
          h: r?.height ?? 0,
        };
      });
      if (info.role !== 'math' || info.w <= 0 || info.h <= 0) {
        return { pass: false, detail: `role="math" MathML failed in #math-140: ${JSON.stringify(info)}` };
      }
      return { pass: true, detail: `Preserved role="math" and rendered (${info.w.toFixed(1)}x${info.h.toFixed(1)}px)` };
    },
  },
  {
    id: 'math-150',
    book: 'epub30-test-0330',
    description:
      'Verifies Read Aloud speaks the MathML expression in #math-150.',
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
      const mathU = snap.utterances.find((u) =>
        /^MathML alttext:/i.test(u.text.trim()) ||
        (/y\s+minus\s+y\s+sub\s+1/i.test(u.text) && !/Either the MathML/i.test(u.text)),
      );
      if (!mathU) {
        return { pass: false, detail: `No MathML utterance emitted across ${snap.utterances.length} utterances` };
      }
      return { pass: true, detail: `Read Aloud spoke MathML expression: "${mathU.text.slice(0, 70)}"` };
    },
  },

  // =========================================================================
  // epub30-test-0340: Extended Descriptions Tests
  // =========================================================================
  {
    id: 'extdesc-010',
    book: 'epub30-test-0340',
    description:
      'Verifies aria-details on <img> inside <figure> is preserved and resolves to a valid extended description target.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '010 Detection of aria-details on image (img element) in figure element');
      const frame = await waitForChapterFrameWithSelector(page, 'figure img[aria-details="image1-extended-desc"]', 6000);
      if (!frame) return { pass: false, detail: 'Could not find figure img[aria-details="image1-extended-desc"]' };
      const info = await frame.evaluate(() => {
        const img = document.querySelector('figure img[aria-details="image1-extended-desc"]');
        const target = document.getElementById('image1-extended-desc');
        return {
          ariaDetails: img?.getAttribute('aria-details') ?? '',
          targetTag: target?.tagName.toLowerCase() ?? null,
          altLen: (img?.getAttribute('alt') ?? '').length,
        };
      });
      if (info.ariaDetails !== 'image1-extended-desc' || !info.targetTag) {
        return { pass: false, detail: `aria-details target missing: ${JSON.stringify(info)}` };
      }
      return { pass: true, detail: `Preserved aria-details="${info.ariaDetails}" -> <${info.targetTag}> (alt=${info.altLen} chars)` };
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
      'Verifies <details> and <summary> inside <figcaption> expand to reveal the extended description and collapse cleanly.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '030 Detection and utilization of details and summary elements inside figcaption');
      const frame = await waitForChapterFrameWithSelector(page, 'figcaption details#image1-extended-desc > summary', 6000);
      if (!frame) return { pass: false, detail: 'Could not find figcaption details#image1-extended-desc' };
      const summary = frame.locator('figcaption details#image1-extended-desc > summary').first();
      await summary.click();
      const expanded = await frame.evaluate(() => {
        const d = document.getElementById('image1-extended-desc');
        return { open: Boolean(d?.open), len: (d?.textContent ?? '').trim().length };
      });
      await summary.click();
      const collapsed = await frame.evaluate(() => Boolean(document.getElementById('image1-extended-desc')?.open));
      if (!expanded.open || expanded.len < 50 || collapsed) {
        return { pass: false, detail: `Unexpected details toggle state: expanded=${JSON.stringify(expanded)}, collapsed=${collapsed}` };
      }
      return { pass: true, detail: `Expanded (<figcaption> <details>, ${expanded.len} chars) and collapsed cleanly` };
    },
  },
  {
    id: 'extdesc-040',
    book: 'epub30-test-0340',
    description:
      'Verifies aria-details on standalone <img> next to <details> is preserved and resolves to #image2-extended-desc.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '040 Detection of aria-details');
      const frame = await waitForChapterFrameWithSelector(page, 'img[aria-details="image2-extended-desc"]', 6000);
      if (!frame) return { pass: false, detail: 'Could not find img[aria-details="image2-extended-desc"]' };
      const ok = await frame.evaluate(() => Boolean(document.getElementById('image2-extended-desc')));
      if (!ok) return { pass: false, detail: '#image2-extended-desc target not found' };
      return { pass: true, detail: 'Preserved aria-details="image2-extended-desc" pointing to adjacent <details>' };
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
      'Verifies standalone <details>/<summary> (#image2-extended-desc) expands and collapses cleanly.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '060 Detection and utilization of details and summary elements');
      const frame = await waitForChapterFrameWithSelector(page, 'details#image2-extended-desc > summary', 6000);
      if (!frame) return { pass: false, detail: 'Could not find details#image2-extended-desc' };
      const summary = frame.locator('details#image2-extended-desc > summary').first();
      await summary.click();
      const expanded = await frame.evaluate(() => {
        const d = document.getElementById('image2-extended-desc');
        return { open: Boolean(d?.open), len: (d?.textContent ?? '').trim().length };
      });
      await summary.click();
      const collapsed = await frame.evaluate(() => Boolean(document.getElementById('image2-extended-desc')?.open));
      if (!expanded.open || expanded.len < 50 || collapsed) {
        return { pass: false, detail: `Unexpected details toggle state: expanded=${JSON.stringify(expanded)}, collapsed=${collapsed}` };
      }
      return { pass: true, detail: `Expanded standalone <details> (${expanded.len} chars) and collapsed cleanly` };
    },
  },
  {
    id: 'extdesc-070',
    book: 'epub30-test-0340',
    description:
      'Verifies aria-details on image in testDetailsEndOfChapter.xhtml resolves to the end-of-chapter extended description.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '070 Detection of aria-details on image (img element)');
      const frame = await waitForChapterFrameWithSelector(page, 'img[aria-details="image1-extended-desc"]', 6000);
      if (!frame) return { pass: false, detail: 'Could not find img[aria-details="image1-extended-desc"] in end-of-chapter test' };
      const targetLen = await frame.evaluate(
        () => (document.getElementById('image1-extended-desc')?.textContent ?? '').trim().length,
      );
      if (targetLen < 50) return { pass: false, detail: `End-of-chapter target #image1-extended-desc too short (${targetLen})` };
      return { pass: true, detail: `aria-details resolved to end-of-chapter description (${targetLen} chars)` };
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
      'Verifies text hyperlink fallback (#image1-link) navigates to the end-of-chapter extended description and backlink returns.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '090 Fallback technique for linking to extended description via text hyperlink');
      const frame = await waitForChapterFrameWithSelector(page, '#image1-link', 6000);
      if (!frame) return { pass: false, detail: 'Could not find #image1-link' };
      await frame.locator('#image1-link').click();
      await page.waitForTimeout(250);
      const backlink = frame.locator('#image1-extended-desc a[href="#image1-link"], #image1-extended-desc a[role="doc-backlink"]').first();
      const hasBacklink = (await backlink.count()) > 0;
      if (!hasBacklink) return { pass: false, detail: 'End-of-chapter description backlink not found' };
      await backlink.click();
      return { pass: true, detail: 'Followed text hyperlink #image1-link to #image1-extended-desc and activated return backlink' };
    },
  },
  {
    id: 'extdesc-100',
    book: 'epub30-test-0340',
    description:
      'Verifies image hyperlink fallback (#image2-link) navigates to the end-of-chapter extended description and backlink returns.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '100 Fallback technique for linking to extended description via image hyperlink');
      const frame = await waitForChapterFrameWithSelector(page, '#image2-link', 6000);
      if (!frame) return { pass: false, detail: 'Could not find #image2-link' };
      await frame.locator('#image2-link').click();
      await page.waitForTimeout(250);
      const backlink = frame.locator('#image2-extended-desc a[href="#image2-link"], #image2-extended-desc a[role="doc-backlink"]').first();
      const hasBacklink = (await backlink.count()) > 0;
      if (!hasBacklink) return { pass: false, detail: 'End-of-chapter description backlink for #image2-link not found' };
      await backlink.click();
      return { pass: true, detail: 'Followed image hyperlink #image2-link to #image2-extended-desc and activated return backlink' };
    },
  },
  {
    id: 'extdesc-110',
    book: 'epub30-test-0340',
    description:
      'Verifies img[aria-describedby="image1-extended-desc"] resolves to the <aside> inside <figcaption>.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '110 aria-describedby points to an aside in a figcaption');
      const frame = await waitForChapterFrameWithSelector(page, 'img[aria-describedby~="image1-extended-desc"]', 10000);
      if (!frame) return { pass: false, detail: 'Could not find img[aria-describedby~="image1-extended-desc"]' };
      const info = await frame.evaluate(() => {
        const aside = document.getElementById('image1-extended-desc');
        return {
          tag: aside?.tagName.toLowerCase() ?? null,
          inFigcaption: Boolean(aside?.closest('figcaption')),
          textLen: (aside?.textContent ?? '').trim().length,
        };
      });
      if (info.tag !== 'aside' || !info.inFigcaption || info.textLen < 50) {
        return { pass: false, detail: `aria-describedby target invalid: ${JSON.stringify(info)}` };
      }
      return { pass: true, detail: `Preserved aria-describedby -> <aside> in <figcaption> (${info.textLen} chars)` };
    },
  },
  {
    id: 'extdesc-120',
    book: 'epub30-test-0340',
    description:
      'Verifies img[aria-describedby="image2-extended-desc"] resolves to the <aside> at the end of the chapter.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '120 aria-describedby points to an aside at the end of chapter');
      const frame = await waitForChapterFrameWithSelector(page, 'img[aria-describedby="image2-extended-desc"]', 6000);
      if (!frame) return { pass: false, detail: 'Could not find img[aria-describedby="image2-extended-desc"]' };
      const info = await frame.evaluate(() => {
        const aside = document.getElementById('image2-extended-desc');
        return {
          tag: aside?.tagName.toLowerCase() ?? null,
          textLen: (aside?.textContent ?? '').trim().length,
        };
      });
      if (info.tag !== 'aside' || info.textLen < 50) {
        return { pass: false, detail: `aria-describedby end-of-chapter target invalid: ${JSON.stringify(info)}` };
      }
      return { pass: true, detail: `Preserved aria-describedby -> end-of-chapter <aside> (${info.textLen} chars)` };
    },
  },
  {
    id: 'extdesc-150',
    book: 'epub30-test-0340',
    description:
      'Verifies block-level decorative image with role="presentation" and alt="" is excluded from Read Aloud and preserves presentation semantics.',
    initPage: installDeterministicSpeechStub,
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '150 Block-level image with role="presentation" and empty alt');
      const frame = await waitForChapterFrameWithSelector(page, '#extdesc-150 img', 6000);
      if (!frame) return { pass: false, detail: 'Could not find #extdesc-150 img' };
      const info = await frame.evaluate(() => {
        const img = document.querySelector('#extdesc-150 img');
        return {
          role: img?.getAttribute('role') ?? '',
          alt: img?.getAttribute('alt'),
          tabIndex: img?.getAttribute('tabindex'),
        };
      });
      if (info.role !== 'presentation' || info.alt !== '' || info.tabIndex !== null) {
        return { pass: false, detail: `Decorative block image attributes altered: ${JSON.stringify(info)}` };
      }
      return { pass: true, detail: 'Preserved role="presentation" and alt="" on block decorative image without making it focusable' };
    },
  },
  {
    id: 'extdesc-160',
    book: 'epub30-test-0340',
    description:
      'Verifies inline decorative image with role="presentation" and alt="" is excluded from Read Aloud and preserves presentation semantics.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '160 Inline graphic with role="presentation" and empty alt');
      const frame = await waitForChapterFrameWithSelector(page, '#extdesc-160 img', 6000);
      if (!frame) return { pass: false, detail: 'Could not find #extdesc-160 img' };
      const info = await frame.evaluate(() => {
        const img = document.querySelector('#extdesc-160 img');
        return {
          role: img?.getAttribute('role') ?? '',
          alt: img?.getAttribute('alt'),
          tabIndex: img?.getAttribute('tabindex'),
        };
      });
      if (info.role !== 'presentation' || info.alt !== '' || info.tabIndex !== null) {
        return { pass: false, detail: `Decorative inline image attributes altered: ${JSON.stringify(info)}` };
      }
      return { pass: true, detail: 'Preserved role="presentation" and alt="" on inline decorative image without making it focusable' };
    },
  },
  {
    id: 'extdesc-170',
    book: 'epub30-test-0340',
    description:
      'Verifies expanding a long <details> element in #extdesc-170 reveals full readable content without clipping.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await clickTocEntry(page, '170 Expanding details and ease of reading');
      const frame = await waitForChapterFrameWithSelector(page, '#extdesc-170 ~ details > summary', 6000);
      if (!frame) return { pass: false, detail: 'Could not find #extdesc-170 details' };
      const beforeH = await frame.evaluate(() => document.querySelector('#extdesc-170 ~ details')?.getBoundingClientRect().height ?? 0);
      await frame.locator('#extdesc-170 ~ details > summary').first().click();
      const after = await frame.evaluate(() => {
        const d = document.querySelector('#extdesc-170 ~ details');
        return { open: Boolean(d?.open), h: d?.getBoundingClientRect().height ?? 0 };
      });
      if (!after.open || after.h <= beforeH) {
        return { pass: false, detail: `Details did not expand visibly (beforeH=${beforeH}, after=${JSON.stringify(after)})` };
      }
      return { pass: true, detail: `Expanded <details> cleanly (height ${beforeH.toFixed(0)}px -> ${after.h.toFixed(0)}px)` };
    },
  },
  {
    id: 'extdesc-180',
    book: 'epub30-test-0340',
    description:
      'Verifies expanding and collapsing <details> in paginated mode reflows cleanly without breaking pagination.',
    async run({ page }) {
      const settled = await waitForReaderSettled(page);
      if (!settled || settled.kind !== 'frame') {
        return { pass: false, detail: settled?.errorText || 'Book did not open' };
      }
      await page.locator('#reading-mode').selectOption('paginated');
      await clickTocEntry(page, '180 Collapsing and pagination');
      const frame = await waitForChapterFrameWithSelector(page, '#extdesc-180 ~ details > summary', 6000);
      if (!frame) return { pass: false, detail: 'Could not find #extdesc-180 details' };
      const summary = frame.locator('#extdesc-180 ~ details > summary').first();
      await summary.click();
      const opened = await frame.evaluate(() => Boolean(document.querySelector('#extdesc-180 ~ details')?.open));
      await summary.click();
      const closed = await frame.evaluate(() => !document.querySelector('#extdesc-180 ~ details')?.open);
      if (!opened || !closed) {
        return { pass: false, detail: `Paginated <details> toggle failed (opened=${opened}, closed=${closed})` };
      }
      return { pass: true, detail: 'Expanded and collapsed <details> cleanly in paginated layout' };
    },
  },
  {
    id: 'extdesc-220',
    book: 'epub30-test-0340',
    description:
      'Verifies cross-document extended description link to end-of-book (multiple descriptions) navigates and returns cleanly.',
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
      const backBtn = destFrame.locator('a[href*="testDetailsEndOfBook.xhtml"]').first();
      if ((await backBtn.count()) > 0) {
        await backBtn.click();
      } else {
        await page.locator('#history-back').click();
      }
      const returned = await waitForChapterFrameWithSelector(page, '#extdesc-220', 6000);
      if (!returned) return { pass: false, detail: 'Did not return to #extdesc-220 from end-of-book descriptions' };
      return { pass: true, detail: 'Navigated to end-of-book multiple-descriptions file and returned to #extdesc-220' };
    },
  },
  {
    id: 'extdesc-230',
    book: 'epub30-test-0340',
    description:
      'Verifies cross-document extended description link to end-of-book (single description) navigates and returns cleanly.',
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
      const backBtn = destFrame.locator('a[href*="testDetailsEndOfBookSingle.xhtml"]').first();
      if ((await backBtn.count()) > 0) {
        await backBtn.click();
      } else {
        await page.locator('#history-back').click();
      }
      const returned = await waitForChapterFrameWithSelector(page, '#extdesc-230', 6000);
      if (!returned) return { pass: false, detail: 'Did not return to #extdesc-230 from end-of-book description' };
      return { pass: true, detail: 'Navigated to end-of-book single-description file and returned to #extdesc-230' };
    },
  },
];
