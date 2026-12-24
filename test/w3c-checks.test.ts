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
  packageOptions?: Record<string, unknown>;
  run: (ctx: Record<string, unknown>) => Promise<CheckResult>;
}

interface W3cChecksModule {
  MALFORMED_XHTML_ERROR_MESSAGE: string;
  UNSUPPORTED_COMPRESSION_ERROR_MESSAGE: string;
  MALFORMED_ARCHIVE_ERROR_MESSAGE: string;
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

interface TocInspectResult {
  items: Array<{ label: string; href: string; visible: boolean }>;
  listStyleTypes: string[];
}

interface MockPageOptions {
  errorVisible?: boolean;
  errorText?: string;
  readerVisible?: boolean;
  frames?: MockFrame[];
  pageHeading?: string;
  libraryMeta?: LibraryCardMeta | null;
  tocResult?: TocInspectResult | null;
  onNextSection?: () => void;
  onRoleButtonClick?: (name: string) => void;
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
    tocResult = null,
    onNextSection,
    onRoleButtonClick,
  } = options;
  let tocPanelVisible = false;

  return {
    locator: (selector: string) => ({
      isVisible: async () => {
        if (selector === '#error-region') return errorVisible;
        if (selector === '#reader-view') return readerVisible;
        if (selector === '#book-list') return true;
        if (selector === '#toc-panel') return tocPanelVisible;
        return false;
      },
      textContent: async () => {
        if (selector === '#error-region') return errorText;
        if (selector === '#page-heading') return pageHeading;
        return '';
      },
      waitFor: async () => undefined,
      click: async () => {
        if (selector === '#next-section') {
          onNextSection?.();
        }
      },
    }),
    getByRole: (_role: string, opts?: { name?: string }) => ({
      click: async () => {
        if (opts?.name === 'Table of contents') {
          tocPanelVisible = true;
        }
        if (opts?.name) {
          onRoleButtonClick?.(opts.name);
        }
      },
    }),
    frames: () => frames,
    evaluate: async (fn: unknown) => {
      if (String(fn).includes('#toc-list')) {
        return tocResult;
      }
      return libraryMeta;
    },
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

  describe('css-epub-* computed-style checks', () => {
    function createSectionedPage(sections: Array<{ text: string; evalResult: unknown }>) {
      let idx = 0;
      const frame = createMockFrame((fnSource) => {
        const current = sections[idx] ?? sections[sections.length - 1]!;
        if (fnSource.includes('document.documentElement?.textContent')) {
          return current.text;
        }
        return current.evalResult;
      });
      return createMockPage({
        frames: [frame],
        onNextSection: () => {
          idx += 1;
        },
      });
    }

    it('css-epub-hyphens passes on expected computed hyphens and fails when unnormalized', async () => {
      const check = await getCheck('css-epub-hyphens');
      const passFrame = createMockFrame(() => ({ body: 'none', none: 'none', manual: 'manual', auto: 'auto' }));
      expect((await check.run(createCtx(createMockPage({ frames: [passFrame] })))).pass).toBe(true);

      const failFrame = createMockFrame(() => ({ body: 'none', none: 'none', manual: 'none', auto: 'none' }));
      expect((await check.run(createCtx(createMockPage({ frames: [failFrame] })))).pass).toBe(false);
    });

    it('css-epub-line-break passes on expected computed line-break and fails on mismatch', async () => {
      const check = await getCheck('css-epub-line-break');
      const passFrame = createMockFrame(() => ({ auto: 'auto', loose: 'loose', normal: 'normal', strict: 'strict' }));
      expect((await check.run(createCtx(createMockPage({ frames: [passFrame] })))).pass).toBe(true);

      const failFrame = createMockFrame(() => ({ auto: 'auto', loose: 'auto', normal: 'auto', strict: 'auto' }));
      expect((await check.run(createCtx(createMockPage({ frames: [failFrame] })))).pass).toBe(false);
    });

    it('css-epub-text-align-last passes on all 7 values and fails on mismatch', async () => {
      const check = await getCheck('css-epub-text-align-last');
      const passFrame = createMockFrame(() => ({
        auto: 'auto',
        start: 'start',
        end: 'end',
        left: 'left',
        right: 'right',
        center: 'center',
        justify: 'justify',
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [passFrame] })))).pass).toBe(true);

      const failFrame = createMockFrame(() => ({
        auto: 'auto',
        start: 'auto',
        end: 'auto',
        left: 'auto',
        right: 'auto',
        center: 'auto',
        justify: 'auto',
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [failFrame] })))).pass).toBe(false);
    });

    it('css-epub-text-combine-horizontal passes when horizontal maps to all and fails otherwise', async () => {
      const check = await getCheck('css-epub-text-combine-horizontal');
      const passFrame = createMockFrame(() => ({
        writingMode: 'vertical-rl',
        horizNone: 'none',
        horizAll: 'all',
        legacyNone: 'none',
        legacyHoriz: 'all',
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [passFrame] })))).pass).toBe(true);

      const failFrame = createMockFrame(() => ({
        writingMode: 'vertical-rl',
        horizNone: 'none',
        horizAll: 'all',
        legacyNone: 'none',
        legacyHoriz: 'none',
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [failFrame] })))).pass).toBe(false);
    });

    it('css-epub-text-emphasis passes across 4 sections and fails on missing style/color/position', async () => {
      const check = await getCheck('css-epub-text-emphasis');
      const validSec1 = {
        filledDot: { style: 'dot', color: 'rgb(0, 0, 0)', position: 'over' },
        filledCircle: { style: 'circle', color: 'rgb(0, 0, 0)', position: 'over' },
        filledDoubleCircle: { style: 'double-circle', color: 'rgb(0, 0, 0)', position: 'over' },
        filledTriangle: { style: 'triangle', color: 'rgb(0, 0, 0)', position: 'over' },
        filledSesame: { style: 'sesame', color: 'rgb(0, 0, 0)', position: 'over' },
        charA: { style: '"a"', color: 'rgb(0, 0, 0)', position: 'over' },
        openDot: { style: 'open dot', color: 'rgb(0, 0, 0)', position: 'over' },
        blueDot: { style: 'dot', color: 'rgb(0, 0, 255)', position: 'over' },
        underDot: { style: 'dot', color: 'rgb(0, 0, 0)', position: 'under' },
      };

      const passPage = createSectionedPage([
        { text: 'section 1', evalResult: validSec1 },
        { text: 'forces from the rest of the Greeks', evalResult: { style: 'dot', position: 'over left' } },
        { text: 'emphasis marks appear to the right', evalResult: null },
        { text: 'supplicates Jupiter', evalResult: { style: 'dot', position: 'over' } },
      ]);
      expect((await check.run(createCtx(passPage))).pass).toBe(true);

      const failSec1Page = createSectionedPage([
        { text: 'section 1', evalResult: { ...validSec1, blueDot: { style: 'none', color: 'rgb(0, 0, 0)', position: 'over' } } },
      ]);
      expect((await check.run(createCtx(failSec1Page))).pass).toBe(false);
    });

    it('css-epub-text-orientation passes when sideways-right maps to sideways and fails otherwise', async () => {
      const check = await getCheck('css-epub-text-orientation');
      const passPage = createSectionedPage([
        { text: 'intro', evalResult: null },
        {
          text: 'turned 90 degrees',
          evalResult: {
            writingMode: 'vertical-rl',
            mixed: 'mixed',
            upright: 'upright',
            sideways: 'sideways',
            sidewaysRight: 'sideways',
          },
        },
      ]);
      expect((await check.run(createCtx(passPage))).pass).toBe(true);

      const failPage = createSectionedPage([
        { text: 'intro', evalResult: null },
        {
          text: 'turned 90 degrees',
          evalResult: {
            writingMode: 'vertical-rl',
            mixed: 'mixed',
            upright: 'upright',
            sideways: 'sideways',
            sidewaysRight: 'mixed',
          },
        },
      ]);
      expect((await check.run(createCtx(failPage))).pass).toBe(false);
    });

    it('css-epub-text-transform passes on full-width and fails on none', async () => {
      const check = await getCheck('css-epub-text-transform');
      const passFrame = createMockFrame(() => ({ writingMode: 'vertical-rl', textTransform: 'full-width' }));
      expect((await check.run(createCtx(createMockPage({ frames: [passFrame] })))).pass).toBe(true);

      const failFrame = createMockFrame(() => ({ writingMode: 'vertical-rl', textTransform: 'none' }));
      expect((await check.run(createCtx(createMockPage({ frames: [failFrame] })))).pass).toBe(false);
    });

    it('css-epub-text-underline-position passes across 5 sections and fails on mismatch', async () => {
      const check = await getCheck('css-epub-text-underline-position');
      const passPage = createSectionedPage([
        { text: 'Spear-Danes', evalResult: 'auto' },
        { text: 'former fame', evalResult: 'under' },
        { text: '或日の暮方の事である', evalResult: { writingMode: 'vertical-rl', pos: 'under left' } },
        { text: 'sits to the right', evalResult: null },
        { text: '羅生門', evalResult: { writingMode: 'vertical-rl', pos: 'under right' } },
      ]);
      expect((await check.run(createCtx(passPage))).pass).toBe(true);

      const failPage = createSectionedPage([
        { text: 'Spear-Danes', evalResult: 'auto' },
        { text: 'former fame', evalResult: 'auto' },
      ]);
      expect((await check.run(createCtx(failPage))).pass).toBe(false);
    });

    it('css-epub-word-break passes on normal/keep-all/break-all and fails on mismatch', async () => {
      const check = await getCheck('css-epub-word-break');
      const passFrame = createMockFrame(() => ({ normal: 'normal', keepAll: 'keep-all', breakAll: 'break-all' }));
      expect((await check.run(createCtx(createMockPage({ frames: [passFrame] })))).pass).toBe(true);

      const failFrame = createMockFrame(() => ({ normal: 'normal', keepAll: 'normal', breakAll: 'normal' }));
      expect((await check.run(createCtx(createMockPage({ frames: [failFrame] })))).pass).toBe(false);
    });

    it('css-epub-writing-mode passes across 3 sections and fails on mismatch', async () => {
      const check = await getCheck('css-epub-writing-mode');
      const passPage = createSectionedPage([
        { text: 'renders horizontally', evalResult: 'horizontal-tb' },
        { text: 'starting from the right-hand side', evalResult: 'vertical-rl' },
        { text: 'starting from the left-hand side', evalResult: 'vertical-lr' },
      ]);
      expect((await check.run(createCtx(passPage))).pass).toBe(true);

      const failPage = createSectionedPage([
        { text: 'renders horizontally', evalResult: 'horizontal-tb' },
        { text: 'starting from the right-hand side', evalResult: 'horizontal-tb' },
      ]);
      expect((await check.run(createCtx(failPage))).pass).toBe(false);
    });
  });

  describe('nav-* TOC checks', () => {
    function makeToc(labels: string[], listStyleTypes = ['none', 'none']): TocInspectResult {
      return {
        items: labels.map((label, idx) => ({
          label,
          href: `EPUB/content_00${idx + 1}.xhtml`,
          visible: true,
        })),
        listStyleTypes,
      };
    }

    it('nav-access passes when the single TOC link is visible and fails otherwise', async () => {
      const check = await getCheck('nav-access');
      const frame = createMockFrame(() => '');

      const passPage = createMockPage({
        frames: [frame],
        tocResult: makeToc(['Test passes if you can see this link']),
      });
      expect((await check.run(createCtx(passPage))).pass).toBe(true);

      const failPage = createMockPage({
        frames: [frame],
        tocResult: makeToc([]),
      });
      expect((await check.run(createCtx(failPage))).pass).toBe(false);
    });

    it(
      'nav-activation passes when clicking the second TOC link navigates to content_002.xhtml',
      async () => {
        const check = await getCheck('nav-activation');
        let currentText =
          'Test passes if you can use the navigation document to reach the linked content document.';
        const frame = createMockFrame(() => currentText);

        const passPage = createMockPage({
          frames: [frame],
          tocResult: makeToc(['1st content document', 'Click to access 2nd content document']),
          onRoleButtonClick: (name) => {
            if (name === 'Click to access 2nd content document') {
              currentText = 'Test passes if the navigation link leads here.';
            }
          },
        });
        expect((await check.run(createCtx(passPage))).pass).toBe(true);

        const failPage = createMockPage({
          frames: [createMockFrame(() => 'wrong page')],
          tocResult: makeToc(['1st content document', 'Click to access 2nd content document']),
        });
        expect((await check.run(createCtx(failPage))).pass).toBe(false);
      },
      10_000,
    );

    for (const testId of ['nav-non-text_img', 'nav-non-text_img_title'] as const) {
      it(`${testId} passes on alt label + navigation and fails on raw href or title fallback`, async () => {
        const check = await getCheck(testId);
        let currentText = 'Start page';
        const frame = createMockFrame(() => currentText);

        const passPage = createMockPage({
          frames: [frame],
          tocResult: makeToc(['Start page', 'Description of the Abbey of Sénanque']),
          onRoleButtonClick: (name) => {
            if (name === 'Description of the Abbey of Sénanque') {
              currentText =
                'This is the placeholder of a more detailed description of the Abbey of Sénanque, in France.';
            }
          },
        });
        expect((await check.run(createCtx(passPage))).pass).toBe(true);

        const rawHrefPage = createMockPage({
          frames: [createMockFrame(() => 'Start page')],
          tocResult: makeToc(['Start page', 'EPUB/senanque.xhtml']),
        });
        expect((await check.run(createCtx(rawHrefPage))).pass).toBe(false);

        const titleFallbackPage = createMockPage({
          frames: [createMockFrame(() => 'Start page')],
          tocResult: makeToc(['Start page', 'Image of the Abbey']),
        });
        expect((await check.run(createCtx(titleFallbackPage))).pass).toBe(false);
      });
    }

    it('nav-spine_in-spine passes when both links are visible in #toc-list and fails otherwise', async () => {
      const check = await getCheck('nav-spine_in-spine');
      const frame = createMockFrame(() => '');

      const passPage = createMockPage({
        frames: [frame],
        tocResult: makeToc([
          'Test passes if you can see two links (first link)',
          'Test passes if you can see two links (second link)',
        ]),
      });
      expect((await check.run(createCtx(passPage))).pass).toBe(true);

      const failPage = createMockPage({
        frames: [frame],
        tocResult: makeToc(['Test passes if you can see two links (first link)']),
      });
      expect((await check.run(createCtx(failPage))).pass).toBe(false);
    });

    it('nav-spine_in-spine-hidden-toc-css passes when second item is display:none in spine but visible in TOC', async () => {
      const check = await getCheck('nav-spine_in-spine-hidden-toc-css');

      const passFrame = createMockFrame(() => ({
        firstDisplay: 'list-item',
        secondDisplay: 'none',
        secondHiddenAttr: false,
      }));
      const passPage = createMockPage({
        frames: [passFrame],
        tocResult: makeToc(['The first link', 'The second link']),
      });
      expect((await check.run(createCtx(passPage))).pass).toBe(true);

      const visibleInSpineFrame = createMockFrame(() => ({
        firstDisplay: 'list-item',
        secondDisplay: 'list-item',
        secondHiddenAttr: false,
      }));
      expect(
        (
          await check.run(
            createCtx(
              createMockPage({
                frames: [visibleInSpineFrame],
                tocResult: makeToc(['The first link', 'The second link']),
              }),
            ),
          )
        ).pass,
      ).toBe(false);

      const missingInTocPage = createMockPage({
        frames: [passFrame],
        tocResult: makeToc(['The first link']),
      });
      expect((await check.run(createCtx(missingInTocPage))).pass).toBe(false);
    });

    it('nav-spine_in-spine-hidden-toc-html passes when second item is hidden in spine but visible in TOC', async () => {
      const check = await getCheck('nav-spine_in-spine-hidden-toc-html');

      const passFrame = createMockFrame(() => ({
        firstDisplay: 'list-item',
        secondDisplay: 'none',
        secondHiddenAttr: true,
      }));
      const passPage = createMockPage({
        frames: [passFrame],
        tocResult: makeToc(['The first link', 'The second link']),
      });
      expect((await check.run(createCtx(passPage))).pass).toBe(true);

      const missingAttrFrame = createMockFrame(() => ({
        firstDisplay: 'list-item',
        secondDisplay: 'none',
        secondHiddenAttr: false,
      }));
      expect(
        (
          await check.run(
            createCtx(
              createMockPage({
                frames: [missingAttrFrame],
                tocResult: makeToc(['The first link', 'The second link']),
              }),
            ),
          )
        ).pass,
      ).toBe(false);
    });

    it('nav-spine_in-spine-no-list-style passes when spine uses lower-greek and #toc-list uses none', async () => {
      const check = await getCheck('nav-spine_in-spine-no-list-style');
      const passFrame = createMockFrame(() => 'lower-greek');

      const passPage = createMockPage({
        frames: [passFrame],
        tocResult: makeToc(
          ['Test passes if you can see two links: the first link', 'the second link'],
          ['none', 'none', 'none'],
        ),
      });
      expect((await check.run(createCtx(passPage))).pass).toBe(true);

      const numberedTocPage = createMockPage({
        frames: [passFrame],
        tocResult: makeToc(
          ['Test passes if you can see two links: the first link', 'the second link'],
          ['lower-greek', 'lower-greek'],
        ),
      });
      expect((await check.run(createCtx(numberedTocPage))).pass).toBe(false);
    });

    it(
      'nav-spine_not-in-spine passes when content_001 opens and both TOC links are visible',
      async () => {
        const check = await getCheck('nav-spine_not-in-spine');
        const frame = createMockFrame(
          () => 'Test passes if you can access the two links in the navigation document, which is not in the spine.',
        );

        const passPage = createMockPage({
          frames: [frame],
          tocResult: makeToc([
            'Test passes if you can see two links (first link)',
            'Test passes if you can see two links (second link)',
          ]),
        });
        expect((await check.run(createCtx(passPage))).pass).toBe(true);

        const wrongFrame = createMockFrame(() => 'Unexpected content');
        expect(
          (
            await check.run(
              createCtx(
                createMockPage({
                  frames: [wrongFrame],
                  tocResult: makeToc([
                    'Test passes if you can see two links (first link)',
                    'Test passes if you can see two links (second link)',
                  ]),
                }),
              ),
            )
          ).pass,
        ).toBe(false);
      },
      10_000,
    );
  });

  describe('ocf-* font obfuscation and invalid ZIP container checks', () => {
    it('ocf-font_obfuscation passes when Lobster loads and applies on .font-truetype and fails otherwise', async () => {
      const check = await getCheck('ocf-font_obfuscation');
      const passFrame = createMockFrame(() => ({
        loaded: true,
        applied: true,
        loadedFaces: ['Lobster'],
        computedFamily: '"Lobster"',
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [passFrame] })))).pass).toBe(true);

      const unloadedFrame = createMockFrame(() => ({
        loaded: false,
        applied: true,
        loadedFaces: [],
        computedFamily: '"Lobster"',
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [unloadedFrame] })))).pass).toBe(false);
    });

    it('ocf-font_obfuscation_bis passes when .font-truetype exists and Lobster does not load, and fails when Lobster loads or element is missing', async () => {
      const check = await getCheck('ocf-font_obfuscation_bis');
      const passFrame = createMockFrame(() => ({
        found: true,
        loaded: false,
        loadedFaces: [],
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [passFrame] })))).pass).toBe(true);

      const loadedFrame = createMockFrame(() => ({
        found: true,
        loaded: true,
        loadedFaces: ['Lobster'],
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [loadedFrame] })))).pass).toBe(false);

      const missingElFrame = createMockFrame(() => ({
        found: false,
        loaded: false,
        loadedFaces: [],
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [missingElFrame] })))).pass).toBe(false);
    });

    it('ocf-zip-comp configures BZIP2 packaging and requires the unsupported compression rejection alert', async () => {
      const { UNSUPPORTED_COMPRESSION_ERROR_MESSAGE, MALFORMED_ARCHIVE_ERROR_MESSAGE } = await loadChecksModule();
      const check = await getCheck('ocf-zip-comp');
      expect(check.packageOptions).toEqual({ compressionMethod: 12 });

      const passPage = createMockPage({
        errorVisible: true,
        errorText: UNSUPPORTED_COMPRESSION_ERROR_MESSAGE,
        readerVisible: false,
      });
      expect((await check.run(createCtx(passPage))).pass).toBe(true);

      const wrongErrorPage = createMockPage({
        errorVisible: true,
        errorText: MALFORMED_ARCHIVE_ERROR_MESSAGE,
        readerVisible: false,
      });
      expect((await check.run(createCtx(wrongErrorPage))).pass).toBe(false);

      const renderedPage = createMockPage({
        frames: [createMockFrame(() => 'rendered')],
      });
      expect((await check.run(createCtx(renderedPage))).pass).toBe(false);
    });

    it('ocf-zip-mult configures multiDisk packaging and requires the malformed archive rejection alert', async () => {
      const { UNSUPPORTED_COMPRESSION_ERROR_MESSAGE, MALFORMED_ARCHIVE_ERROR_MESSAGE } = await loadChecksModule();
      const check = await getCheck('ocf-zip-mult');
      expect(check.packageOptions).toEqual({ multiDisk: true });

      const passPage = createMockPage({
        errorVisible: true,
        errorText: MALFORMED_ARCHIVE_ERROR_MESSAGE,
        readerVisible: false,
      });
      expect((await check.run(createCtx(passPage))).pass).toBe(true);

      const wrongErrorPage = createMockPage({
        errorVisible: true,
        errorText: UNSUPPORTED_COMPRESSION_ERROR_MESSAGE,
        readerVisible: false,
      });
      expect((await check.run(createCtx(wrongErrorPage))).pass).toBe(false);

      const renderedPage = createMockPage({
        frames: [createMockFrame(() => 'rendered')],
      });
      expect((await check.run(createCtx(renderedPage))).pass).toBe(false);
    });
  });

  describe('cnt-svg-support', () => {
    function createDomEvalFrame(fakeDoc: unknown): MockFrame {
      return {
        url: () => 'blob:http://127.0.0.1/svg-spine',
        evaluate: async (fn: unknown) => {
          const fnSource = String(fn);
          if (fnSource.includes('document.readyState')) {
            return true;
          }
          const prevDoc = (globalThis as Record<string, unknown>).document;
          (globalThis as Record<string, unknown>).document = fakeDoc;
          try {
            return (fn as () => unknown)();
          } finally {
            if (prevDoc === undefined) {
              delete (globalThis as Record<string, unknown>).document;
            } else {
              (globalThis as Record<string, unknown>).document = prevDoc;
            }
          }
        },
      };
    }

    function createFakeSvgElement(options: { width: number; height: number; hasGraphics: boolean }) {
      return {
        tagName: 'svg',
        querySelector: () => (options.hasGraphics ? { tagName: 'path' } : null),
        getBoundingClientRect: () => ({ width: options.width, height: options.height }),
      };
    }

    function createWrappedXhtmlDoc(options: {
      hasCspMeta: boolean;
      bodyChildren: Array<{ tagName: string; querySelector?: () => unknown; getBoundingClientRect?: () => unknown }>;
    }) {
      const metas = options.hasCspMeta
        ? [{ getAttribute: (name: string) => (name === 'http-equiv' ? 'Content-Security-Policy' : null) }]
        : [];
      return {
        documentElement: { tagName: 'html' },
        head: { querySelectorAll: () => metas },
        body: { children: options.bodyChildren },
      };
    }

    it('passes for a bare <svg> root with graphics and positive dimensions', async () => {
      const check = await getCheck('cnt-svg-support');
      const svg = createFakeSvgElement({ width: 400, height: 300, hasGraphics: true });
      const frame = createDomEvalFrame({ documentElement: svg, head: null, body: null });
      const res = await check.run(createCtx(createMockPage({ frames: [frame] })));
      expect(res.pass).toBe(true);
      expect(res.detail).toContain('400x300px');
    });

    it('passes for a SEC-02 XHTML-wrapped spine <svg> with CSP meta, single <svg> body child, graphics, and positive dimensions', async () => {
      const check = await getCheck('cnt-svg-support');
      const svg = createFakeSvgElement({ width: 640, height: 480, hasGraphics: true });
      const frame = createDomEvalFrame(createWrappedXhtmlDoc({ hasCspMeta: true, bodyChildren: [svg] }));
      const res = await check.run(createCtx(createMockPage({ frames: [frame] })));
      expect(res.pass).toBe(true);
      expect(res.detail).toContain('XHTML-wrapped');
      expect(res.detail).toContain('640x480px');
    });

    it('fails for zero-size <svg> (both bare and wrapped)', async () => {
      const check = await getCheck('cnt-svg-support');
      const zeroBareSvg = createFakeSvgElement({ width: 0, height: 300, hasGraphics: true });
      const bareFrame = createDomEvalFrame({ documentElement: zeroBareSvg, head: null, body: null });
      expect((await check.run(createCtx(createMockPage({ frames: [bareFrame] })))).pass).toBe(false);

      const zeroWrappedSvg = createFakeSvgElement({ width: 400, height: 0, hasGraphics: true });
      const wrappedFrame = createDomEvalFrame(createWrappedXhtmlDoc({ hasCspMeta: true, bodyChildren: [zeroWrappedSvg] }));
      expect((await check.run(createCtx(createMockPage({ frames: [wrappedFrame] })))).pass).toBe(false);
    });

    it('fails for an empty <svg> without graphics elements', async () => {
      const check = await getCheck('cnt-svg-support');
      const emptySvg = createFakeSvgElement({ width: 400, height: 300, hasGraphics: false });
      const frame = createDomEvalFrame(createWrappedXhtmlDoc({ hasCspMeta: true, bodyChildren: [emptySvg] }));
      const res = await check.run(createCtx(createMockPage({ frames: [frame] })));
      expect(res.pass).toBe(false);
      expect(res.detail).toContain('"hasGraphics":false');
    });

    it('fails for non-wrapper XHTML documents (missing CSP meta, non-SVG body, or multiple body children)', async () => {
      const check = await getCheck('cnt-svg-support');
      const validSvg = createFakeSvgElement({ width: 400, height: 300, hasGraphics: true });

      const noCspFrame = createDomEvalFrame(createWrappedXhtmlDoc({ hasCspMeta: false, bodyChildren: [validSvg] }));
      expect((await check.run(createCtx(createMockPage({ frames: [noCspFrame] })))).pass).toBe(false);

      const htmlErrorPageFrame = createDomEvalFrame(
        createWrappedXhtmlDoc({ hasCspMeta: true, bodyChildren: [{ tagName: 'p' }] }),
      );
      expect((await check.run(createCtx(createMockPage({ frames: [htmlErrorPageFrame] })))).pass).toBe(false);

      const multiChildFrame = createDomEvalFrame(
        createWrappedXhtmlDoc({ hasCspMeta: true, bodyChildren: [validSvg, { tagName: 'p' }] }),
      );
      expect((await check.run(createCtx(createMockPage({ frames: [multiChildFrame] })))).pass).toBe(false);
    });
  });

  describe('new pub-* checks (JXL, audio, data URLs, XML external entity, xml+suffix fallback)', () => {
    it('pub-cmt-jxl passes when <img> decodes with non-zero dimensions and fails when zero-sized', async () => {
      const check = await getCheck('pub-cmt-jxl');
      const passFrame = createMockFrame(() => ({
        found: true,
        complete: true,
        naturalWidth: 320,
        naturalHeight: 240,
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [passFrame] })))).pass).toBe(true);

      const failFrame = createMockFrame(() => ({
        found: true,
        complete: true,
        naturalWidth: 0,
        naturalHeight: 0,
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [failFrame] })))).pass).toBe(false);
    }, 10_000);

    for (const testId of ['pub-cmt-mp3', 'pub-cmt-mp4', 'pub-cmt-opus'] as const) {
      it(`${testId} passes for a loaded blob: <audio> and fails on non-blob src, readyState 0, zero duration, or media error`, async () => {
        const check = await getCheck(testId);

        const passFrame = createMockFrame(() => ({
          found: true,
          src: 'blob:http://127.0.0.1:4173/audio-1',
          readyState: 4,
          duration: 3.5,
          error: null,
        }));
        expect((await check.run(createCtx(createMockPage({ frames: [passFrame] })))).pass).toBe(true);

        const nonBlobFrame = createMockFrame(() => ({
          found: true,
          src: 'aud/001.mp3',
          readyState: 4,
          duration: 3.5,
          error: null,
        }));
        expect((await check.run(createCtx(createMockPage({ frames: [nonBlobFrame] })))).pass).toBe(false);

        const errorFrame = createMockFrame(() => ({
          found: true,
          src: 'blob:http://127.0.0.1:4173/audio-1',
          readyState: 0,
          duration: NaN,
          error: { code: 4, message: 'MEDIA_ERR_SRC_NOT_SUPPORTED' },
        }));
        expect((await check.run(createCtx(createMockPage({ frames: [errorFrame] })))).pass).toBe(false);
      }, 15_000);
    }

    it('pub-data-urls_top-level-content passes when inline data: <img> loads in page 1 and fails if missing or navigated away', async () => {
      const check = await getCheck('pub-data-urls_top-level-content');

      const passFrame = createMockFrame((fnSource) => {
        if (fnSource.includes('textContent')) {
          return 'Test passes if you can see the SVG below (instead of on its own page).';
        }
        return { found: true, complete: true, naturalWidth: 200, naturalHeight: 34 };
      });
      expect((await check.run(createCtx(createMockPage({ frames: [passFrame] })))).pass).toBe(true);

      const navigatedPage = {
        ...createMockPage({ frames: [passFrame] }),
        url: () => 'data:image/svg+xml,%3Csvg%3E%3C/svg%3E',
      };
      expect((await check.run(createCtx(navigatedPage))).pass).toBe(false);

      const missingImgFrame = createMockFrame((fnSource) => {
        if (fnSource.includes('textContent')) {
          return 'Test passes if you can see the SVG below.';
        }
        return { found: false, complete: false, naturalWidth: 0, naturalHeight: 0 };
      });
      expect((await check.run(createCtx(createMockPage({ frames: [missingImgFrame] })))).pass).toBe(false);
    }, 10_000);

    it('pub-foreign_xml-suffix-spine passes on fallback XHTML text and fails on raw XML text', async () => {
      const check = await getCheck('pub-foreign_xml-suffix-spine');

      const passFrame = createMockFrame(() => 'Test passes if you see this text.');
      expect((await check.run(createCtx(createMockPage({ frames: [passFrame] })))).pass).toBe(true);

      const failFrame = createMockFrame(() => 'Test fails. Call me Ishmael.');
      expect((await check.run(createCtx(createMockPage({ frames: [failFrame] })))).pass).toBe(false);
    }, 10_000);

    it('pub-xml-external-id passes when external entity is unresolved and fails if failure text appears', async () => {
      const check = await getCheck('pub-xml-external-id');

      const passFrame = createMockFrame(() => 'Test passes unless a failure statement follows this paragraph.');
      expect((await check.run(createCtx(createMockPage({ frames: [passFrame] })))).pass).toBe(true);

      const failFrame = createMockFrame(
        () => 'Test passes unless a failure statement follows this paragraph. The test fails.',
      );
      expect((await check.run(createCtx(createMockPage({ frames: [failFrame] })))).pass).toBe(false);
    }, 10_000);
  });
});
