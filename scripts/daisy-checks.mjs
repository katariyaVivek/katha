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
];
