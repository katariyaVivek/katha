import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const CHECKS_MODULE = join(REPO_ROOT, 'scripts', 'w3c-checks.mjs');

interface CheckResult {
  pass: boolean;
  detail: string;
}

interface W3cCheck {
  id: string;
  group: string;
  description: string;
  run: (ctx: Record<string, unknown>) => Promise<CheckResult>;
}

interface W3cChecksModule {
  MALFORMED_XHTML_ERROR_MESSAGE: string;
  W3C_CHECKS: W3cCheck[];
}

interface MockFrame {
  url: () => string;
  evaluate: (fn: unknown, arg?: unknown) => Promise<unknown>;
}

interface LibraryCardMeta {
  fullText: string;
  titleText: string;
  authorText: string;
  spans: Array<{ tag: string; cls: string; text: string }>;
}

interface MockPageOptions {
  errorVisible?: boolean;
  errorText?: string;
  readerVisible?: boolean;
  frames?: MockFrame[];
  pageHeading?: string;
  libraryMeta?: LibraryCardMeta | null;
}

async function loadChecksModule(): Promise<W3cChecksModule> {
  return (await import(CHECKS_MODULE)) as W3cChecksModule;
}

async function getCheck(id: string): Promise<W3cCheck> {
  const mod = await loadChecksModule();
  const check = mod.W3C_CHECKS.find((c) => c.id === id);
  if (!check) {
    throw new Error(`W3C check "${id}" not found`);
  }
  return check;
}

function createMockFrame(
  evaluateHandler: (fnSource: string, arg?: unknown) => unknown | Promise<unknown>,
  url = 'blob:http://127.0.0.1/chapter-1',
): MockFrame {
  return {
    url: () => url,
    evaluate: async (fn: unknown, arg?: unknown) => {
      const fnSource = String(fn);
      if (fnSource.includes('document.readyState')) {
        return true;
      }
      return evaluateHandler(fnSource, arg);
    },
  };
}

function createMockPage(options: MockPageOptions = {}) {
  const {
    errorVisible = false,
    errorText = '',
    readerVisible = true,
    frames = [],
    pageHeading = '',
    libraryMeta = null,
  } = options;

  return {
    locator: (selector: string) => ({
      isVisible: async () => {
        if (selector === '#error-region') return errorVisible;
        if (selector === '#reader-view') return readerVisible;
        if (selector === '#book-list') return true;
        return false;
      },
      textContent: async () => {
        if (selector === '#error-region') return errorText;
        if (selector === '#page-heading') return pageHeading;
        return '';
      },
      waitFor: async () => undefined,
    }),
    getByRole: () => ({
      click: async () => undefined,
    }),
    frames: () => frames,
    evaluate: async () => libraryMeta,
    waitForTimeout: async () => undefined,
    url: () => 'http://127.0.0.1:4173/',
  };
}

function createCtx(page: ReturnType<typeof createMockPage>, blockedUrls: string[] = []) {
  return {
    page,
    blockedUrls,
    baseUrl: 'http://127.0.0.1:4173',
  };
}

describe('hardened W3C checks in scripts/w3c-checks.mjs', () => {
  describe('pub-xml-non-validating_unclosed and pub-xml-names (checkXmlErrorReported)', () => {
    for (const testId of ['pub-xml-non-validating_unclosed', 'pub-xml-names'] as const) {
      it(`${testId} fails on unrelated archive or storage error alerts`, async () => {
        const check = await getCheck(testId);
        const archiveErrPage = createMockPage({
          errorVisible: true,
          errorText: 'Unsafe EPUB archive rejected: this file is damaged or not structured like a valid EPUB archive.',
          readerVisible: false,
        });
        const archiveRes = await check.run(createCtx(archiveErrPage));
        expect(archiveRes.pass).toBe(false);
        expect(archiveRes.detail).toContain('unrelated error alert');

        const genericErrPage = createMockPage({
          errorVisible: true,
          errorText: 'Could not open this book. Please choose a valid, DRM-free .epub file.',
          readerVisible: false,
        });
        const genericRes = await check.run(createCtx(genericErrPage));
        expect(genericRes.pass).toBe(false);
      });

      it(`${testId} fails when chapter frame renders without a parsererror element`, async () => {
        const check = await getCheck(testId);
        const frame = createMockFrame(() => false);
        const page = createMockPage({ frames: [frame] });
        const res = await check.run(createCtx(page));
        expect(res.pass).toBe(false);
        expect(res.detail).toContain('without any reader error or parsererror');
      });

      it(`${testId} passes on the MalformedXhtmlError alert or a DOM parsererror`, async () => {
        const { MALFORMED_XHTML_ERROR_MESSAGE } = await loadChecksModule();
        const check = await getCheck(testId);

        const alertPage = createMockPage({
          errorVisible: true,
          errorText: MALFORMED_XHTML_ERROR_MESSAGE,
          readerVisible: false,
        });
        const alertRes = await check.run(createCtx(alertPage));
        expect(alertRes.pass).toBe(true);

        const parserErrorFrame = createMockFrame(() => true);
        const framePage = createMockPage({ frames: [parserErrorFrame] });
        const frameRes = await check.run(createCtx(framePage));
        expect(frameRes.pass).toBe(true);
      });
    }
  });

  describe('pkg-lang_but_not_content', () => {
    it('fails on empty chapter frame or missing <q> element', async () => {
      const check = await getCheck('pkg-lang_but_not_content');

      const emptyFrame = createMockFrame(() => ({
        lang: '',
        hasExpectedText: false,
        hasQ: false,
        matchesLangFr: false,
        quotes: '',
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [emptyFrame] })))).pass).toBe(false);

      const missingQFrame = createMockFrame(() => ({
        lang: '',
        hasExpectedText: true,
        hasQ: false,
        matchesLangFr: false,
        quotes: '',
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [missingQFrame] })))).pass).toBe(false);
    });

    it('fails when computed quotes contain French guillemets or French language is inherited', async () => {
      const check = await getCheck('pkg-lang_but_not_content');

      const guillemetQuotesFrame = createMockFrame(() => ({
        lang: '',
        hasExpectedText: true,
        hasQ: true,
        matchesLangFr: false,
        quotes: '"«" "»" "‹" "›"',
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [guillemetQuotesFrame] })))).pass).toBe(false);

      const langFrMatchFrame = createMockFrame(() => ({
        lang: '',
        hasExpectedText: true,
        hasQ: true,
        matchesLangFr: true,
        quotes: 'auto',
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [langFrMatchFrame] })))).pass).toBe(false);

      const rootLangFrFrame = createMockFrame(() => ({
        lang: 'fr',
        hasExpectedText: true,
        hasQ: true,
        matchesLangFr: true,
        quotes: 'auto',
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [rootLangFrFrame] })))).pass).toBe(false);
    });

    it('passes when chapter text and <q> render without French language or guillemets', async () => {
      const check = await getCheck('pkg-lang_but_not_content');
      const validFrame = createMockFrame(() => ({
        lang: '',
        hasExpectedText: true,
        hasQ: true,
        matchesLangFr: false,
        quotes: 'auto',
      }));
      const res = await check.run(createCtx(createMockPage({ frames: [validFrame] })));
      expect(res.pass).toBe(true);
    });
  });

  describe('pkg-manifest-unlisted-resource', () => {
    it('fails on empty chapter frame, missing <img>, or loaded <img>', async () => {
      const check = await getCheck('pkg-manifest-unlisted-resource');

      const emptyFrame = createMockFrame(() => ({
        hasExpectedText: false,
        found: false,
        loaded: false,
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [emptyFrame] })))).pass).toBe(false);

      const missingImgFrame = createMockFrame(() => ({
        hasExpectedText: true,
        found: false,
        loaded: false,
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [missingImgFrame] })))).pass).toBe(false);

      const loadedImgFrame = createMockFrame(() => ({
        hasExpectedText: true,
        found: true,
        loaded: true,
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [loadedImgFrame] })))).pass).toBe(false);
    });

    it('passes when expected chapter text and <img> exist and the unlisted image did not load', async () => {
      const check = await getCheck('pkg-manifest-unlisted-resource');
      const validFrame = createMockFrame(() => ({
        hasExpectedText: true,
        found: true,
        loaded: false,
      }));
      const res = await check.run(createCtx(createMockPage({ frames: [validFrame] })));
      expect(res.pass).toBe(true);
    });
  });

  describe('sec-untrusted-consent_network', () => {
    it('fails on empty chapter frame, outbound requests, red background, or remote script text', async () => {
      const check = await getCheck('sec-untrusted-consent_network');

      const emptyFrame = createMockFrame(() => ({ bg: 'rgba(0, 0, 0, 0)', text: '' }));
      expect((await check.run(createCtx(createMockPage({ frames: [emptyFrame] })))).pass).toBe(false);

      const validText = 'Test passes if none of the following resources are loaded before the reader has given consent.';

      const blockedFrame = createMockFrame(() => ({ bg: 'rgba(0, 0, 0, 0)', text: validText }));
      expect(
        (await check.run(createCtx(createMockPage({ frames: [blockedFrame] }), ['https://example.com/a.css']))).pass,
      ).toBe(false);

      const redBgFrame = createMockFrame(() => ({ bg: 'rgb(255, 0, 0)', text: validText }));
      expect((await check.run(createCtx(createMockPage({ frames: [redBgFrame] })))).pass).toBe(false);

      const remoteScriptFrame = createMockFrame(() => ({
        bg: 'rgba(0, 0, 0, 0)',
        text: `${validText} Remote script executed`,
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [remoteScriptFrame] })))).pass).toBe(false);
    });

    it('passes when expected chapter body text renders with no outbound requests or remote effects', async () => {
      const check = await getCheck('sec-untrusted-consent_network');
      const validFrame = createMockFrame(() => ({
        bg: 'rgba(0, 0, 0, 0)',
        text: 'Test passes if none of the following resources are loaded before the reader has given consent.',
      }));
      const res = await check.run(createCtx(createMockPage({ frames: [validFrame] })));
      expect(res.pass).toBe(true);
    });
  });

  describe('cnt-svg-css-reference', () => {
    function createSvgFrame(pixelResult: Record<string, unknown>) {
      return createMockFrame((fnSource) => {
        if (fnSource.includes('naturalWidth') && !fnSource.includes('getContext')) {
          return { found: true, complete: true, naturalWidth: 300, naturalHeight: 264 };
        }
        return pixelResult;
      });
    }

    it('fails when rendered pixels show leaked host .fil0 star pattern or empty canvas', async () => {
      const check = await getCheck('cnt-svg-css-reference');

      const leakedStarPatternFrame = createSvgFrame({
        ok: true,
        totalPainted: 6542,
        solidGreen: 0,
        semiGreen: 6407,
      });
      expect((await check.run(createCtx(createMockPage({ frames: [leakedStarPatternFrame] })))).pass).toBe(false);

      const strippedStyleBlackFrame = createSvgFrame({
        ok: true,
        totalPainted: 8289,
        solidGreen: 0,
        semiGreen: 0,
      });
      expect((await check.run(createCtx(createMockPage({ frames: [strippedStyleBlackFrame] })))).pass).toBe(false);

      const emptyCanvasFrame = createSvgFrame({
        ok: true,
        totalPainted: 0,
        solidGreen: 0,
        semiGreen: 0,
      });
      expect((await check.run(createCtx(createMockPage({ frames: [emptyCanvasFrame] })))).pass).toBe(false);

      const failedReadbackFrame = createSvgFrame({
        ok: false,
        reason: 'Canvas pixel sampling failed: tainted',
      });
      expect((await check.run(createCtx(createMockPage({ frames: [failedReadbackFrame] })))).pass).toBe(false);
    });

    it('passes when loaded <img> renders solid opaque green pixels isolated from host CSS', async () => {
      const check = await getCheck('cnt-svg-css-reference');
      const isolatedFrame = createSvgFrame({
        ok: true,
        totalPainted: 8288,
        solidGreen: 6938,
        semiGreen: 1350,
      });
      const res = await check.run(createCtx(createMockPage({ frames: [isolatedFrame] })));
      expect(res.pass).toBe(true);
    });
  });

  describe('pkg-creator-order', () => {
    it('fails when any creator is missing or any pair among the five creators is out of order', async () => {
      const check = await getCheck('pkg-creator-order');
      const frame = createMockFrame(() => true);

      const swappedMiddle = createMockPage({
        frames: [frame],
        libraryMeta: {
          fullText: 'pkg-creator-orderDave Cramer, Dan Lazin, Wendy Reid, Ivan Herman, Brady Duga · 2.1 KB',
          titleText: 'pkg-creator-order',
          authorText: '',
          spans: [],
        },
      });
      expect((await check.run(createCtx(swappedMiddle))).pass).toBe(false);

      const swappedLast = createMockPage({
        frames: [frame],
        libraryMeta: {
          fullText: 'pkg-creator-orderDave Cramer, Wendy Reid, Dan Lazin, Brady Duga, Ivan Herman · 2.1 KB',
          titleText: 'pkg-creator-order',
          authorText: '',
          spans: [],
        },
      });
      expect((await check.run(createCtx(swappedLast))).pass).toBe(false);

      const missingCreator = createMockPage({
        frames: [frame],
        libraryMeta: {
          fullText: 'pkg-creator-orderDave Cramer, Wendy Reid, Dan Lazin, Ivan Herman · 2.1 KB',
          titleText: 'pkg-creator-order',
          authorText: '',
          spans: [],
        },
      });
      expect((await check.run(createCtx(missingCreator))).pass).toBe(false);
    });

    it('passes when all five creators appear in strict order', async () => {
      const check = await getCheck('pkg-creator-order');
      const frame = createMockFrame(() => true);
      const validPage = createMockPage({
        frames: [frame],
        libraryMeta: {
          fullText: 'pkg-creator-orderDave Cramer, Wendy Reid, Dan Lazin, Ivan Herman, Brady Duga · 2.1 KB',
          titleText: 'pkg-creator-order',
          authorText: '',
          spans: [],
        },
      });
      const res = await check.run(createCtx(validPage));
      expect(res.pass).toBe(true);
    });
  });

  describe('pkg-meta-whitespace', () => {
    function makeMeta(authorSpanText: string): LibraryCardMeta {
      return {
        fullText: `pkg-meta-whitespace${authorSpanText}`,
        titleText: 'pkg-meta-whitespace',
        authorText: '',
        spans: [{ tag: 'span', cls: 'book-details', text: authorSpanText }],
      };
    }

    it('fails on internal newlines, carriage returns, excess spaces, or wrong/missing title', async () => {
      const check = await getCheck('pkg-meta-whitespace');
      const frame = createMockFrame(() => true);

      const newlineAuthor = createMockPage({
        frames: [frame],
        pageHeading: 'pkg-meta-whitespace',
        libraryMeta: makeMeta('Dave\nCramer · 1.2 KB'),
      });
      expect((await check.run(createCtx(newlineAuthor))).pass).toBe(false);

      const crAuthor = createMockPage({
        frames: [frame],
        pageHeading: 'pkg-meta-whitespace',
        libraryMeta: makeMeta('Dave\rCramer · 1.2 KB'),
      });
      expect((await check.run(createCtx(crAuthor))).pass).toBe(false);

      const newlineTitle = createMockPage({
        frames: [frame],
        pageHeading: 'pkg-meta-\nwhitespace',
        libraryMeta: makeMeta('Dave Cramer · 1.2 KB'),
      });
      expect((await check.run(createCtx(newlineTitle))).pass).toBe(false);

      const wrongTitle = createMockPage({
        frames: [frame],
        pageHeading: 'Untitled',
        libraryMeta: makeMeta('Dave Cramer · 1.2 KB'),
      });
      expect((await check.run(createCtx(wrongTitle))).pass).toBe(false);

      const emptyTitle = createMockPage({
        frames: [frame],
        pageHeading: '',
        libraryMeta: makeMeta('Dave Cramer · 1.2 KB'),
      });
      expect((await check.run(createCtx(emptyTitle))).pass).toBe(false);
    });

    it('passes when title matches expected normalized value and author has no excess whitespace', async () => {
      const check = await getCheck('pkg-meta-whitespace');
      const frame = createMockFrame(() => true);
      const validPage = createMockPage({
        frames: [frame],
        pageHeading: 'pkg-meta-whitespace',
        libraryMeta: makeMeta('Dave Cramer · 1.2 KB'),
      });
      const res = await check.run(createCtx(validPage));
      expect(res.pass).toBe(true);
    });
  });
});
