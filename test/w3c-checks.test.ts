import { join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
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
  decodePngPixels: (buf: Buffer) => { width: number; height: number; data: Uint8Array };
  countMatchingPixels: (
    buf: Buffer,
    predicate: (r: number, g: number, b: number, a: number) => boolean,
  ) => { width: number; height: number; total: number; matches: number };
  W3C_CHECKS: W3cCheck[];
}

interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface MockFrame {
  url: () => string;
  evaluate: (fn: unknown, arg?: unknown) => Promise<unknown>;
  frameElement?: () => Promise<{ boundingBox: () => Promise<BoundingBox | null> }>;
  locator?: (selector: string) => {
    first: () => {
      scrollIntoViewIfNeeded: () => Promise<void>;
      screenshot: () => Promise<Buffer>;
    };
    click: () => Promise<void>;
  };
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
  getSectionIndicator?: () => string;
  isNextSectionDisabled?: () => boolean;
  libraryMeta?: LibraryCardMeta | null;
  tocResult?: TocInspectResult | null;
  hasFxl?: boolean;
  fxlHostBox?: BoundingBox | null;
  getFxlHostBox?: () => BoundingBox | null;
  hasPaginator?: boolean;
  getFrames?: () => MockFrame[];
  onScreenshot?: (opts?: { clip?: BoundingBox }) => Buffer | Promise<Buffer>;
  onNextSection?: () => void;
  onRoleButtonClick?: (name: string) => void;
  onSetViewportSize?: (size: { width: number; height: number }) => void;
  onKeyPress?: (key: string) => void;
  getOrientationBannerVisible?: () => boolean;
  getOrientationBannerText?: () => string;
  onOrientationDismiss?: () => void;
  getFxlZoomAttr?: () => string | null;
  getFxlTransform?: () => string;
  onZoomClick?: (selector: string) => void;
  isFootnoteDialogVisible?: () => boolean;
  getFootnoteDialogBody?: () => string;
  onFootnoteClose?: () => void;
  isExternalLinkDialogVisible?: () => boolean;
  getExternalLinkDialogUrl?: () => string;
  onExternalLinkConfirm?: () => void;
  onExternalLinkCancel?: () => void;
  getBookmarkPressed?: () => string;
  onBookmarkToggle?: () => void;
  isBookmarksPanelVisible?: () => boolean;
  onBookmarksToggle?: () => void;
  getBookmarksCountText?: () => string;
  getBookmarkJumpCount?: () => number;
  onBookmarkJumpClick?: (index: number) => void;
  isReadAloudPressed?: () => boolean;
  onReadAloudToggle?: () => void;
  onReadAloudStop?: () => void;
  onReadAloudNext?: () => void;
  onTocLinkClick?: (text: string) => void;
  getMolAudioLatest?: () => Record<string, unknown> | null;
  onMolAudioSeek?: (time: number, dispatchTimeUpdate: boolean) => boolean;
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
  options: {
    screenshotHandler?: (selector: string, callIndex: number) => Buffer | Promise<Buffer>;
    onLinkClick?: (selector: string) => void;
    box?: BoundingBox | null;
    getBox?: () => BoundingBox | null;
  } = {},
): MockFrame {
  const shotCounts = new Map<string, number>();
  return {
    url: () => url,
    frameElement: async () => ({
      boundingBox: async () => (options.getBox ? options.getBox() : (options.box ?? null)),
    }),
    evaluate: async (fn: unknown, arg?: unknown) => {
      const fnSource = String(fn);
      if (fnSource.includes('document.readyState')) {
        return true;
      }
      return evaluateHandler(fnSource, arg);
    },
    locator: (selector: string) => ({
      first: () => ({
        scrollIntoViewIfNeeded: async () => undefined,
        screenshot: async () => {
          const idx = shotCounts.get(selector) ?? 0;
          shotCounts.set(selector, idx + 1);
          if (options.screenshotHandler) {
            return options.screenshotHandler(selector, idx);
          }
          return Buffer.from(`${selector}-${idx}`);
        },
      }),
      click: async () => {
        options.onLinkClick?.(selector);
      },
    }),
  };
}

function createMockPage(options: MockPageOptions = {}) {
  const {
    errorVisible = false,
    errorText = '',
    readerVisible = true,
    frames = [],
    pageHeading = '',
    getSectionIndicator,
    isNextSectionDisabled,
    libraryMeta = null,
    tocResult = null,
    hasFxl = false,
    fxlHostBox = null,
    getFxlHostBox,
    hasPaginator = false,
    getFrames,
    onScreenshot,
    onNextSection,
    onRoleButtonClick,
    onSetViewportSize,
    onKeyPress,
    getOrientationBannerVisible,
    getOrientationBannerText,
    onOrientationDismiss,
    getFxlZoomAttr,
    getFxlTransform,
    onZoomClick,
    isFootnoteDialogVisible,
    getFootnoteDialogBody,
    onFootnoteClose,
    isExternalLinkDialogVisible,
    getExternalLinkDialogUrl,
    onExternalLinkConfirm,
    onExternalLinkCancel,
    getBookmarkPressed,
    onBookmarkToggle,
    isBookmarksPanelVisible,
    onBookmarksToggle,
    getBookmarksCountText,
    getBookmarkJumpCount,
    onBookmarkJumpClick,
    isReadAloudPressed,
    onReadAloudToggle,
    onReadAloudStop,
    onReadAloudNext,
    onTocLinkClick,
    getMolAudioLatest,
    onMolAudioSeek,
  } = options;
  let tocPanelVisible = false;
  let currentViewport = { width: 1280, height: 800 };
  const popupListeners = new Set<(popup: unknown) => void>();
  const popupWaiters: Array<(popup: unknown) => void> = [];

  const emitPopup = (popup: unknown) => {
    for (const listener of popupListeners) {
      listener(popup);
    }
    while (popupWaiters.length > 0) {
      const resolveWaiter = popupWaiters.shift();
      resolveWaiter?.(popup);
    }
  };

  return {
    emitPopup,
    on: (event: string, listener: (arg: unknown) => void) => {
      if (event === 'popup') {
        popupListeners.add(listener);
      }
    },
    off: (event: string, listener: (arg: unknown) => void) => {
      if (event === 'popup') {
        popupListeners.delete(listener);
      }
    },
    waitForEvent: (event: string, opts?: { timeout?: number }) => {
      if (event !== 'popup') {
        return Promise.reject(new Error(`Unsupported mock event: ${event}`));
      }
      return new Promise<unknown>((resolveWaiter, rejectWaiter) => {
        const timeoutMs = Math.min(opts?.timeout ?? 50, 50);
        const timer = setTimeout(() => {
          const idx = popupWaiters.indexOf(onMatch);
          if (idx >= 0) popupWaiters.splice(idx, 1);
          rejectWaiter(new Error('Timed out waiting for popup'));
        }, timeoutMs);
        const onMatch = (popup: unknown) => {
          clearTimeout(timer);
          resolveWaiter(popup);
        };
        popupWaiters.push(onMatch);
      });
    },
    locator: (selector: string) => ({
      isVisible: async () => {
        if (selector === '#error-region') return errorVisible;
        if (selector === '#reader-view') return readerVisible;
        if (selector === '#book-list') return true;
        if (selector === '#toc-panel') return tocPanelVisible;
        if (selector === '#notes-panel') return isBookmarksPanelVisible?.() ?? false;
        if (selector === '#notes-toggle') return true;
        if (selector === '#read-aloud-toggle') return true;
        if (selector === '#orientation-hint-banner') return getOrientationBannerVisible?.() ?? false;
        if (selector === '#footnote-dialog') return isFootnoteDialogVisible?.() ?? false;
        if (selector === '#external-link-dialog') return isExternalLinkDialogVisible?.() ?? false;
        return false;
      },
      isDisabled: async () => {
        if (selector === '#next-section') return isNextSectionDisabled?.() ?? false;
        return false;
      },
      getAttribute: async (attr: string) => {
        if (selector === '#bookmark-toggle' && attr === 'aria-pressed') {
          return getBookmarkPressed?.() ?? 'false';
        }
        if (selector === '#read-aloud-toggle' && attr === 'aria-pressed') {
          return isReadAloudPressed?.() ? 'true' : 'false';
        }
        if (selector === '#notes-tab-bookmarks' && attr === 'aria-selected') {
          return 'true';
        }
        return null;
      },
      count: async () => {
        if (selector === '#bookmarks-list .bookmark-jump-button') {
          return getBookmarkJumpCount?.() ?? 0;
        }
        return 0;
      },
      nth: (index: number) => ({
        click: async () => {
          if (selector === '#bookmarks-list .bookmark-jump-button') {
            onBookmarkJumpClick?.(index);
          }
        },
      }),
      textContent: async () => {
        if (selector === '#error-region') return errorText;
        if (selector === '#page-heading') return pageHeading;
        if (selector === '#section-indicator') return getSectionIndicator?.() ?? '';
        if (selector === '#bookmarks-count') return getBookmarksCountText?.() ?? '';
        if (selector === '#orientation-hint-banner') return getOrientationBannerText?.() ?? '';
        if (selector === '#footnote-dialog-body') return getFootnoteDialogBody?.() ?? '';
        if (selector === '#external-link-dialog-url') return getExternalLinkDialogUrl?.() ?? '';
        return '';
      },
      waitFor: async () => undefined,
      focus: async () => undefined,
      filter: (opts?: { hasText?: string }) => ({
        first: () => ({
          waitFor: async () => undefined,
          click: async () => {
            if (opts?.hasText) {
              onTocLinkClick?.(opts.hasText);
            }
          },
        }),
      }),
      click: async () => {
        if (selector === '#next-section') {
          onNextSection?.();
        } else if (selector === '#bookmark-toggle') {
          onBookmarkToggle?.();
        } else if (selector === '#notes-toggle') {
          onBookmarksToggle?.();
        } else if (selector === '#read-aloud-toggle') {
          onReadAloudToggle?.();
        } else if (selector === '#read-aloud-stop') {
          onReadAloudStop?.();
        } else if (selector === '#read-aloud-next') {
          onReadAloudNext?.();
        } else if (selector === '#toc-toggle') {
          tocPanelVisible = !tocPanelVisible;
        } else if (selector === '#orientation-hint-dismiss') {
          onOrientationDismiss?.();
        } else if (selector === '#fxl-zoom-in' || selector === '#fxl-zoom-out' || selector === '#fxl-zoom-reset') {
          onZoomClick?.(selector);
        } else if (selector === '#footnote-close-button') {
          onFootnoteClose?.();
        } else if (selector === '#external-link-confirm-button') {
          onExternalLinkConfirm?.();
        } else if (selector === '#external-link-cancel-button') {
          onExternalLinkCancel?.();
        }
      },
    }),
    keyboard: {
      press: async (key: string) => {
        onKeyPress?.(key);
      },
    },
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
    frames: () => (getFrames ? getFrames() : frames),
    evaluate: async (fn: unknown) => {
      const src = String(fn);
      if (src.includes('hasPaginator')) {
        return { hasPaginator, hasFxl };
      }
      if (src.includes('foliate-fxl') && src.includes('getComputedStyle')) {
        return { transform: getFxlTransform ? getFxlTransform() : 'none' };
      }
      if (src.includes('foliate-fxl') && src.includes("getAttribute('zoom')")) {
        return getFxlZoomAttr ? getFxlZoomAttr() : 'fit-page';
      }
      if (src.includes('foliate-fxl') && src.includes('getBoundingClientRect')) {
        return getFxlHostBox ? getFxlHostBox() : fxlHostBox;
      }
      if (src.includes('foliate-fxl')) {
        return hasFxl;
      }
      if (src.includes('__kathaMolAudioTracker')) {
        if (src.includes('OriginalAudio')) {
          return undefined;
        }
        if (src.includes('seekLatest')) {
          const match = src.match(/seekLatest\(\s*([0-9.]+)\s*,\s*(true|false)\s*\)/);
          const seekTime = match ? Number(match[1]) : 44.9;
          const dispatch = match ? match[2] === 'true' : true;
          return onMolAudioSeek ? onMolAudioSeek(seekTime, dispatch) : true;
        }
        if (src.includes('getLatest')) {
          return getMolAudioLatest ? getMolAudioLatest() : null;
        }
      }
      if (src.includes('#toc-panel')) {
        return !tocPanelVisible;
      }
      if (src.includes('#toc-list')) {
        return tocResult;
      }
      return libraryMeta;
    },
    screenshot: async (opts?: { clip?: BoundingBox }) => {
      if (onScreenshot) {
        return onScreenshot(opts);
      }
      return Buffer.alloc(0);
    },
    waitForTimeout: async () => undefined,
    viewportSize: () => currentViewport,
    setViewportSize: async (size: { width: number; height: number }) => {
      currentViewport = size;
      onSetViewportSize?.(size);
    },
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

  describe('css-epub-* DOM geometry checks', () => {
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

    it('omits css-epub-hyphens and pkg-linked-records so they report as not_covered', async () => {
      const mod = await loadChecksModule();
      const ids = new Set(mod.W3C_CHECKS.map((c) => c.id));
      expect(ids.has('css-epub-hyphens')).toBe(false);
      expect(ids.has('pkg-linked-records')).toBe(false);
    });

    it('css-epub-text-emphasis passes when rendered emphasis differs from property-off reference and fails when identical', async () => {
      const check = await getCheck('css-epub-text-emphasis');
      const makePage = (identicalForSelector: string | null = null) => {
        let idx = 0;
        const texts = [
          'emphasis-filled-dot',
          'forces from the rest of the Greeks',
          'right of the text next page',
          'supplicates Jupiter',
        ];
        let overridden = false;
        const frame = createMockFrame(
          (fnSource, arg) => {
            if (fnSource.includes('document.documentElement?.textContent')) {
              return texts[idx] ?? texts[texts.length - 1];
            }
            if (fnSource.includes('setProperty') && arg && typeof arg === 'object' && 'val' in arg) {
              overridden = true;
              return { found: true, value: '', priority: '' };
            }
            if (fnSource.includes('removeProperty')) {
              overridden = false;
              return undefined;
            }
            return undefined;
          },
          'blob:http://127.0.0.1/chapter-1',
          {
            screenshotHandler: (sel) => {
              if (identicalForSelector && sel.includes(identicalForSelector)) {
                return Buffer.from('same-pixels');
              }
              return Buffer.from(overridden ? 'off-pixels' : 'on-pixels');
            },
          },
        );
        return createMockPage({
          frames: [frame],
          onNextSection: () => {
            idx += 1;
          },
        });
      };

      expect((await check.run(createCtx(makePage(null)))).pass).toBe(true);
      expect((await check.run(createCtx(makePage('emphasis-filled-dot')))).pass).toBe(false);
      expect((await check.run(createCtx(makePage('emphasis-filled-dot-over-right')))).pass).toBe(false);
    });

    it('css-epub-text-orientation passes on vertical-rl geometry + screenshot diff and fails when collapsed to mixed', async () => {
      const check = await getCheck('css-epub-text-orientation');
      const passGeom = {
        mixed: { enH: 99.5, enW: 17, jpH: 146.2, jpW: 17 },
        upright: { enH: 366.2, enW: 43.4, jpH: 146.2, jpW: 17 },
        sideways: { enH: 99.5, enW: 17, jpH: 131, jpW: 17 },
        sidewaysRight: { enH: 99.5, enW: 17, jpH: 131, jpW: 17 },
      };
      const makePage = (geom: typeof passGeom, identicalScreenshot = false) => {
        let idx = 0;
        let overridden = false;
        const frame = createMockFrame(
          (fnSource, arg) => {
            if (fnSource.includes('document.documentElement?.textContent')) {
              return idx === 0 ? 'tests are next page' : 'This test passes if the English text appears';
            }
            if (fnSource.includes('setProperty') && arg && typeof arg === 'object' && 'val' in arg) {
              overridden = true;
              return { found: true, value: '', priority: '' };
            }
            if (fnSource.includes('removeProperty')) {
              overridden = false;
              return undefined;
            }
            return geom;
          },
          'blob:http://127.0.0.1/chapter-1',
          {
            screenshotHandler: () => Buffer.from(identicalScreenshot || overridden ? 'mixed-png' : 'oriented-png'),
          },
        );
        return createMockPage({
          frames: [frame],
          onNextSection: () => {
            idx += 1;
          },
        });
      };

      expect((await check.run(createCtx(makePage(passGeom, false)))).pass).toBe(true);

      // Negative control: property removed collapses all 4 paragraphs to mixed geometry.
      const allMixedGeom = {
        mixed: passGeom.mixed,
        upright: passGeom.mixed,
        sideways: passGeom.mixed,
        sidewaysRight: passGeom.mixed,
      };
      expect((await check.run(createCtx(makePage(allMixedGeom, false)))).pass).toBe(false);

      // Negative control: identical rendered pixels against mixed reference must fail.
      expect((await check.run(createCtx(makePage(passGeom, true)))).pass).toBe(false);
    });

    it('css-epub-text-underline-position passes when underline shifts across modes and fails when unchanged', async () => {
      const check = await getCheck('css-epub-text-underline-position');
      const makePage = (failSectionIdx: number | null = null) => {
        let idx = 0;
        const texts = [
          'sits at the baseline',
          'sits below the descenders',
          '或日の暮方の事である。',
          'right of the text next page',
          '羅生門の下で雨やみを待っていた。',
        ];
        let overridden = false;
        const frame = createMockFrame(
          (fnSource, arg) => {
            if (fnSource.includes('document.documentElement?.textContent')) {
              return texts[idx] ?? texts[texts.length - 1];
            }
            if (fnSource.includes('setProperty') && arg && typeof arg === 'object' && 'val' in arg) {
              overridden = true;
              return { found: true, value: '', priority: '' };
            }
            if (fnSource.includes('removeProperty')) {
              overridden = false;
              return undefined;
            }
            return undefined;
          },
          'blob:http://127.0.0.1/chapter-1',
          {
            screenshotHandler: () => {
              if (failSectionIdx === idx) {
                return Buffer.from('unchanged-underline');
              }
              return Buffer.from(overridden ? 'off-underline' : 'on-underline');
            },
          },
        );
        return createMockPage({
          frames: [frame],
          onNextSection: () => {
            idx += 1;
          },
        });
      };

      expect((await check.run(createCtx(makePage(null)))).pass).toBe(true);
      expect((await check.run(createCtx(makePage(1)))).pass).toBe(false);
      expect((await check.run(createCtx(makePage(2)))).pass).toBe(false);
      expect((await check.run(createCtx(makePage(4)))).pass).toBe(false);
    });

    it('css-epub-line-break passes on valid wrapping geometry and fails on overflow or unnormalized breaks', async () => {
      const check = await getCheck('css-epub-line-break');
      const unwrapped = {
        docClientW: 718,
        docScrollW: 718,
        docOverflow: false,
        tenCharWidth: 160,
        auto: { width: 336, right: 420, overflow: false, lines: ['auto:', 'そこは湖のほとりで木々が輝いていた。', 'その景色に、美しいなぁと思わずつぶやいた。'] },
        loose: { width: 336, right: 420, overflow: false, lines: ['loose:', 'そこは湖のほとりで木々が輝いていた。', 'その景色に、美しいなぁと思わずつぶやいた。'] },
        normal: { width: 336, right: 420, overflow: false, lines: ['normal:', 'そこは湖のほとりで木々が輝いていた。', 'その景色に、美しいなぁと思わずつぶやいた。'] },
        strict: { width: 336, right: 420, overflow: false, lines: ['strict:', 'そこは湖のほとりで木々が輝いていた。', 'その景色に、美しいなぁと思わずつぶやいた。'] },
      };
      const wrappedPass = {
        docClientW: 254,
        docScrollW: 254,
        docOverflow: false,
        tenCharWidth: 160,
        auto: { width: 168, right: 180, overflow: false, lines: ['auto:', 'そこは湖のほとりで', '木々が輝いていた。', 'その景色に、美しいな', 'ぁと思わずつぶやい', 'た。'] },
        loose: { width: 168, right: 180, overflow: false, lines: ['loose:', 'そこは湖のほとりで木', '々が輝いていた。', 'その景色に、美しいな', 'ぁと思わずつぶやい', 'た。'] },
        normal: { width: 168, right: 180, overflow: false, lines: ['normal:', 'そこは湖のほとりで', '木々が輝いていた。', 'その景色に、美しいな', 'ぁと思わずつぶやい', 'た。'] },
        strict: { width: 168, right: 180, overflow: false, lines: ['strict:', 'そこは湖のほとりで', '木々が輝いていた。', 'その景色に、美しい', 'なぁと思わずつぶやい', 'た。'] },
      };

      let width = 1280;
      const passFrame = createMockFrame(() => (width <= 300 ? wrappedPass : unwrapped));
      const passPage = createMockPage({
        frames: [passFrame],
        onSetViewportSize: (s) => {
          width = s.width;
        },
      });
      expect((await check.run(createCtx(passPage))).pass).toBe(true);
      expect(width).toBe(1280);

      // Even if computed line-break were set, identical unnormalized wrapping geometry must fail.
      const badGeom = {
        ...wrappedPass,
        loose: { ...wrappedPass.auto, lines: wrappedPass.auto.lines },
        strict: { ...wrappedPass.auto, lines: wrappedPass.auto.lines },
      };
      const failGeomFrame = createMockFrame(() => badGeom);
      expect((await check.run(createCtx(createMockPage({ frames: [failGeomFrame] })))).pass).toBe(false);

      // Horizontal overflow must fail even when line breaks match.
      const overflowFrame = createMockFrame(() => ({ ...wrappedPass, docOverflow: true, docScrollW: 320 }));
      expect((await check.run(createCtx(createMockPage({ frames: [overflowFrame] })))).pass).toBe(false);
    });

    it('css-epub-text-align-last passes on all 7 aligned last-line boxes and fails on bad alignment geometry', async () => {
      const check = await getCheck('css-epub-text-align-last');
      const leftBox = { lines: 4, containerWidth: 546, lastWidth: 300, leftGap: 0, rightGap: 246 };
      const passGeom = {
        auto: leftBox,
        start: leftBox,
        end: { lines: 6, containerWidth: 546, lastWidth: 20, leftGap: 0, rightGap: 526 },
        left: leftBox,
        right: { lines: 3, containerWidth: 546, lastWidth: 401, leftGap: 145, rightGap: 0 },
        center: { lines: 6, containerWidth: 546, lastWidth: 160, leftGap: 193, rightGap: 193 },
        justify: { lines: 4, containerWidth: 546, lastWidth: 546, leftGap: 0, rightGap: 0 },
      };
      const passFrame = createMockFrame(() => passGeom);
      expect((await check.run(createCtx(createMockPage({ frames: [passFrame] })))).pass).toBe(true);

      // Bad geometry (center aligned left instead of centered) fails even if CSS property were set.
      const badCenterFrame = createMockFrame(() => ({
        ...passGeom,
        center: leftBox,
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [badCenterFrame] })))).pass).toBe(false);

      // Bad geometry (justify not spanning full container width) fails.
      const badJustifyFrame = createMockFrame(() => ({
        ...passGeom,
        justify: leftBox,
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [badJustifyFrame] })))).pass).toBe(false);
    });

    it('css-epub-text-combine-horizontal passes on horizontal combined digit rects and fails on vertical uncombined digits', async () => {
      const check = await getCheck('css-epub-text-combine-horizontal');
      const uncombined = [
        {
          width: 17,
          height: 46.8,
          d0: { x: 100, y: 50, width: 17, height: 8 },
          d1: { x: 100, y: 58, width: 17, height: 8 },
        },
      ];
      const combinedSpan = {
        width: 17,
        height: 16,
        d0: { x: 100, y: 50, width: 8, height: 16 },
        d1: { x: 108, y: 50, width: 8, height: 16 },
      };
      const passFrame = createMockFrame(() => ({
        horizNone: uncombined,
        horizAll: [combinedSpan, combinedSpan, combinedSpan],
        legacyNone: uncombined,
        legacyHoriz: [combinedSpan, combinedSpan, combinedSpan],
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [passFrame] })))).pass).toBe(true);

      // Same 17x16 box size, but digits stacked vertically instead of side-by-side must fail.
      const uncombinedPair = {
        width: 17,
        height: 16,
        d0: { x: 100, y: 50, width: 17, height: 8 },
        d1: { x: 100, y: 58, width: 17, height: 8 },
      };
      const failFrame = createMockFrame(() => ({
        horizNone: uncombined,
        horizAll: [combinedSpan, combinedSpan, combinedSpan],
        legacyNone: uncombined,
        legacyHoriz: [uncombinedPair, uncombinedPair, uncombinedPair],
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [failFrame] })))).pass).toBe(false);
    });

    it('css-epub-text-transform passes on full-width vertical advance and fails on half-width sideways advance', async () => {
      const check = await getCheck('css-epub-text-transform');
      const passFrame = createMockFrame(() => ({
        verticalProgression: true,
        cjkWidth: 17,
        cjkHeight: 162,
        cjkPerChar: 18,
        latinWidth: 17,
        latinHeight: 204,
        latinPerChar: 17,
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [passFrame] })))).pass).toBe(true);

      // Narrow sideways Latin advance (Chromium without full-width support) fails.
      const failFrame = createMockFrame(() => ({
        verticalProgression: true,
        cjkWidth: 17,
        cjkHeight: 162,
        cjkPerChar: 18,
        latinWidth: 17,
        latinHeight: 90.6,
        latinPerChar: 7.55,
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [failFrame] })))).pass).toBe(false);
    });

    it('css-epub-word-break passes on wrapped lines with mid-word breaks only in break-all and fails on bad geometry', async () => {
      const check = await getCheck('css-epub-word-break');
      const passFrame = createMockFrame(() => ({
        normal: { lineCount: 4, midWordBreaks: 0 },
        keepAll: { lineCount: 6, midWordBreaks: 0 },
        breakAll: { lineCount: 6, midWordBreaks: 2 },
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [passFrame] })))).pass).toBe(true);

      // break-all without any mid-word breaks fails even if computed word-break were break-all.
      const failNoMidWord = createMockFrame(() => ({
        normal: { lineCount: 4, midWordBreaks: 0 },
        keepAll: { lineCount: 6, midWordBreaks: 0 },
        breakAll: { lineCount: 6, midWordBreaks: 0 },
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [failNoMidWord] })))).pass).toBe(false);

      // keep-all with mid-word breaks fails.
      const failKeepAllBreak = createMockFrame(() => ({
        normal: { lineCount: 4, midWordBreaks: 0 },
        keepAll: { lineCount: 6, midWordBreaks: 1 },
        breakAll: { lineCount: 6, midWordBreaks: 2 },
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [failKeepAllBreak] })))).pass).toBe(false);
    });

    it('css-epub-writing-mode passes on horizontal-tb, vertical-rl, vertical-lr geometry and fails on wrong progression', async () => {
      const check = await getCheck('css-epub-writing-mode');
      const sec1Pass = {
        c0: { x: 86, y: 180, width: 8, height: 17 },
        c5: { x: 135, y: 180, width: 16, height: 17 },
        pRect: { left: 86, top: 176, right: 632, bottom: 202, width: 546, height: 26 },
        h1Rect: { left: 70, top: 33, right: 648, bottom: 86, width: 578, height: 53 },
        lineRects: [{ x: 86, y: 180, width: 467, height: 17 }],
      };
      const sec2Pass = {
        c0: { x: 63, y: 74, width: 17, height: 8 },
        c5: { x: 63, y: 127, width: 17, height: 18 },
        pRect: { left: 32, top: 74, right: 85, bottom: 521, width: 53, height: 447 },
        h1Rect: { left: 106, top: 58, right: 159, bottom: 537, width: 53, height: 479 },
        lineRects: [
          { x: 63, y: 74, width: 17, height: 398 },
          { x: 37, y: 74, width: 17, height: 351 },
        ],
      };
      const sec3Pass = {
        c0: { x: 117, y: 74, width: 17, height: 8 },
        c5: { x: 117, y: 127, width: 17, height: 18 },
        pRect: { left: 112, top: 74, right: 165, bottom: 521, width: 53, height: 447 },
        h1Rect: { left: 37, top: 58, right: 90, bottom: 537, width: 53, height: 479 },
        lineRects: [
          { x: 117, y: 74, width: 17, height: 398 },
          { x: 143, y: 74, width: 17, height: 342 },
        ],
      };

      const passPage = createSectionedPage([
        { text: 'renders horizontally', evalResult: sec1Pass },
        { text: 'starting from the right-hand side', evalResult: sec2Pass },
        { text: 'starting from the left-hand side', evalResult: sec3Pass },
      ]);
      expect((await check.run(createCtx(passPage))).pass).toBe(true);

      // Section 2 rendered horizontally instead of vertical-rl must fail.
      const failPage = createSectionedPage([
        { text: 'renders horizontally', evalResult: sec1Pass },
        { text: 'starting from the right-hand side', evalResult: sec1Pass },
      ]);
      expect((await check.run(createCtx(failPage))).pass).toBe(false);

      // Section 3 progressing right-to-left instead of left-to-right must fail.
      const wrongDirPage = createSectionedPage([
        { text: 'renders horizontally', evalResult: sec1Pass },
        { text: 'starting from the right-hand side', evalResult: sec2Pass },
        { text: 'starting from the left-hand side', evalResult: sec2Pass },
      ]);
      expect((await check.run(createCtx(wrongDirPage))).pass).toBe(false);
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
      it(`${testId} passes when blob: <audio> decodes and advances playback, and fails on metadata-only, zero decodedBytes, zero currentTime, or play/media error`, async () => {
        const check = await getCheck(testId);

        const passFrame = createMockFrame(() => ({
          found: true,
          src: 'blob:http://127.0.0.1:4173/audio-1',
          readyState: 4,
          duration: 3.5,
          currentTime: 0.25,
          decodedBytes: 4096,
          playError: null,
          error: null,
        }));
        expect((await check.run(createCtx(createMockPage({ frames: [passFrame] })))).pass).toBe(true);

        // Negative control: metadata-only (readyState === 1) without decoded playback must fail.
        const metadataOnlyFrame = createMockFrame(() => ({
          found: true,
          src: 'blob:http://127.0.0.1:4173/audio-1',
          readyState: 1,
          duration: 3.5,
          currentTime: 0,
          decodedBytes: 0,
          playError: null,
          error: null,
        }));
        expect((await check.run(createCtx(createMockPage({ frames: [metadataOnlyFrame] })))).pass).toBe(false);

        // Negative control: zero decoded bytes or failed play() must fail.
        const zeroDecodedFrame = createMockFrame(() => ({
          found: true,
          src: 'blob:http://127.0.0.1:4173/audio-1',
          readyState: 4,
          duration: 3.5,
          currentTime: 0.2,
          decodedBytes: 0,
          playError: null,
          error: null,
        }));
        expect((await check.run(createCtx(createMockPage({ frames: [zeroDecodedFrame] })))).pass).toBe(false);

        const playErrFrame = createMockFrame(() => ({
          found: true,
          src: 'blob:http://127.0.0.1:4173/audio-1',
          readyState: 4,
          duration: 3.5,
          currentTime: 0,
          decodedBytes: 0,
          playError: 'NotSupportedError: no supported sources',
          error: null,
        }));
        expect((await check.run(createCtx(createMockPage({ frames: [playErrFrame] })))).pass).toBe(false);
      }, 20_000);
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

  describe('pkg-spine-progression-pre-paginated', () => {
    function createFxlPage(spreads: number[][], options: { reverseKeys?: boolean; jumpToPage1OnBack?: boolean } = {}) {
      let idx = 0;
      const frame = createMockFrame(() =>
        spreads[idx]!.map((p) => `Test passes if document paginates left-to-right (page ${p})`).join('\n'),
      );
      return createMockPage({
        hasFxl: true,
        frames: [frame],
        onKeyPress: (key) => {
          const forward = options.reverseKeys ? 'ArrowLeft' : 'ArrowRight';
          const backward = options.reverseKeys ? 'ArrowRight' : 'ArrowLeft';
          if (key === forward) {
            idx = Math.min(spreads.length - 1, idx + 1);
          } else if (key === backward) {
            idx = options.jumpToPage1OnBack ? 0 : Math.max(0, idx - 1);
          }
        },
      });
    }

    it('passes on strict LTR spread progression [1] -> [2,3] -> [4] -> [2,3] -> [1]', async () => {
      const check = await getCheck('pkg-spine-progression-pre-paginated');
      const page = createFxlPage([[1], [2, 3], [4]]);
      expect((await check.run(createCtx(page))).pass).toBe(true);
    });

    it('fails when ArrowLeft advances from page 1, when pages are skipped, or when ArrowLeft jumps past previous spread', async () => {
      const check = await getCheck('pkg-spine-progression-pre-paginated');

      // Reversed RTL bindings: ArrowLeft advances from page 1 -> must fail.
      expect((await check.run(createCtx(createFxlPage([[1], [2, 3], [4]], { reverseKeys: true })))).pass).toBe(false);

      // Skipped intermediate pages ([1] -> [4]) -> must fail.
      expect((await check.run(createCtx(createFxlPage([[1], [4]])))).pass).toBe(false);

      // ArrowLeft from [4] jumping straight to [1] instead of [2, 3] -> must fail.
      expect((await check.run(createCtx(createFxlPage([[1], [2, 3], [4]], { jumpToPage1OnBack: true })))).pass).toBe(false);
    }, 10_000);
  });

  describe('cnt-svg-embedded', () => {
    function createEmbeddedSvgPage(
      info: { width: number; height: number; paths: Array<{ width: number; height: number; fill: string }> } | null,
      painted = true,
    ) {
      let overridden = false;
      const frame = createMockFrame(
        (fnSource, arg) => {
          if (fnSource.includes('setProperty') && arg && typeof arg === 'object' && 'val' in arg) {
            overridden = true;
            return { found: true, value: '', priority: '' };
          }
          if (fnSource.includes('removeProperty')) {
            overridden = false;
            return undefined;
          }
          return info;
        },
        'blob:http://127.0.0.1/chapter-1',
        {
          screenshotHandler: () => Buffer.from(!painted || overridden ? 'blank-bg' : 'red-svg-pixels'),
        },
      );
      return createMockPage({ frames: [frame] });
    }

    it('passes when inline <svg> renders red .fil0 paths with non-zero bounds and painted pixels', async () => {
      const check = await getCheck('cnt-svg-embedded');
      const page = createEmbeddedSvgPage({
        width: 404,
        height: 355,
        paths: [
          { width: 404, height: 355, fill: 'rgb(255, 0, 0)' },
          { width: 237, height: 129, fill: 'rgb(255, 0, 0)' },
        ],
      });
      expect((await check.run(createCtx(page))).pass).toBe(true);
    });

    it('fails on empty <svg>, wrong fill, zero-sized path, or unpainted pixels', async () => {
      const check = await getCheck('cnt-svg-embedded');

      // Empty <svg> with non-zero bounding box but stripped paths -> must fail.
      expect((await check.run(createCtx(createEmbeddedSvgPage({ width: 404, height: 355, paths: [] })))).pass).toBe(
        false,
      );

      // Stripped CSS (default black fill instead of red) -> must fail.
      expect(
        (
          await check.run(
            createCtx(
              createEmbeddedSvgPage({
                width: 404,
                height: 355,
                paths: [
                  { width: 404, height: 355, fill: 'rgb(0, 0, 0)' },
                  { width: 237, height: 129, fill: 'rgb(0, 0, 0)' },
                ],
              }),
            ),
          )
        ).pass,
      ).toBe(false);

      // Unpainted/invisible SVG matching visibility: hidden -> must fail.
      expect(
        (
          await check.run(
            createCtx(
              createEmbeddedSvgPage(
                {
                  width: 404,
                  height: 355,
                  paths: [
                    { width: 404, height: 355, fill: 'rgb(255, 0, 0)' },
                    { width: 237, height: 129, fill: 'rgb(255, 0, 0)' },
                  ],
                },
                false,
              ),
            ),
          )
        ).pass,
      ).toBe(false);
    });
  });

  describe('pub-file-urls', () => {
    it('passes when chapter renders with zero file: frames and zero inaccessible or populated iframes', async () => {
      const check = await getCheck('pub-file-urls');
      const chapterFrame = createMockFrame(() => ({
        hasExpectedText: true,
        count: 0,
        inaccessibleCount: 0,
        leakedText: '',
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [chapterFrame] })))).pass).toBe(true);
    });

    it('fails when a file: frame exists in page.frames(), an iframe is cross-origin inaccessible, or local text leaks', async () => {
      const check = await getCheck('pub-file-urls');
      const cleanChapterFrame = createMockFrame(() => ({
        hasExpectedText: true,
        count: 0,
        inaccessibleCount: 0,
        leakedText: '',
      }));
      const fileChildFrame = createMockFrame(() => '', 'file:///var/log/lastlog');

      // Loaded file:// child frame in page.frames() -> must fail.
      expect(
        (await check.run(createCtx(createMockPage({ frames: [cleanChapterFrame, fileChildFrame] })))).pass,
      ).toBe(false);

      // Cross-origin inaccessible iframe (SecurityError / null contentDocument) -> must fail.
      const inaccessibleFrame = createMockFrame(() => ({
        hasExpectedText: true,
        count: 1,
        inaccessibleCount: 1,
        leakedText: '',
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [inaccessibleFrame] })))).pass).toBe(false);

      // Leaked text inside iframe -> must fail.
      const leakedFrame = createMockFrame(() => ({
        hasExpectedText: true,
        count: 1,
        inaccessibleCount: 0,
        leakedText: 'root:x:0:0:root',
      }));
      expect((await check.run(createCtx(createMockPage({ frames: [leakedFrame] })))).pass).toBe(false);
    });
  });

  describe('pkg-spine-duplicate-item-rendering and pkg-spine-duplicate-item-hyperlink', () => {
    function createDuplicateSpinePage(options: {
      initialText: string;
      staleFrameOnStep?: number;
      keepNextEnabledAtEnd?: boolean;
      hyperlinkTargetSection?: number;
    }) {
      let sec = 1;
      let marker: number | null = null;
      const frame = createMockFrame(
        (fnSource, arg) => {
          if (fnSource.includes('__kathaDupStep =') && !fnSource.includes('prevMarker')) {
            marker = typeof arg === 'number' ? arg : 1;
            return undefined;
          }
          if (fnSource.includes('prevMarker')) {
            return {
              text: sec === 1 ? options.initialText : 'This document occurs three times in the spine.',
              prevMarker: marker,
            };
          }
          return sec === 1 ? options.initialText : 'This document occurs three times in the spine.';
        },
        'blob:http://127.0.0.1/chapter-1',
        {
          onLinkClick: () => {
            sec = options.hyperlinkTargetSection ?? 2;
            marker = null;
          },
        },
      );

      return createMockPage({
        frames: [frame],
        getSectionIndicator: () => `Section ${sec} of 4`,
        isNextSectionDisabled: () => (options.keepNextEnabledAtEnd ? false : sec >= 4),
        onNextSection: () => {
          sec = Math.min(4, sec + 1);
          if (options.staleFrameOnStep !== sec) {
            marker = null;
          }
        },
      });
    }

    it('pkg-spine-duplicate-item-rendering passes on 3 fresh duplicate frames and fails on stale frame or enabled #next-section at end', async () => {
      const check = await getCheck('pkg-spine-duplicate-item-rendering');
      const passPage = createDuplicateSpinePage({
        initialText: 'Test passes if the reading system displays three identical pages after this one.',
      });
      expect((await check.run(createCtx(passPage))).pass).toBe(true);

      // Negative control: stale frame (no remount on section 3) -> must fail.
      const stalePage = createDuplicateSpinePage({
        initialText: 'Test passes if the reading system displays three identical pages after this one.',
        staleFrameOnStep: 3,
      });
      expect((await check.run(createCtx(stalePage))).pass).toBe(false);

      // Negative control: #next-section still enabled at Section 4 of 4 -> must fail.
      const enabledEndPage = createDuplicateSpinePage({
        initialText: 'Test passes if the reading system displays three identical pages after this one.',
        keepNextEnabledAtEnd: true,
      });
      expect((await check.run(createCtx(enabledEndPage))).pass).toBe(false);
    }, 15_000);

    it('pkg-spine-duplicate-item-hyperlink passes when link lands on Section 2 and steps through 3 and 4, and fails on wrong duplicate or stale frame', async () => {
      const check = await getCheck('pkg-spine-duplicate-item-hyperlink');
      const passPage = createDuplicateSpinePage({
        initialText: 'Test passes if clicking this link navigates to the first of three duplicate documents.',
      });
      expect((await check.run(createCtx(passPage))).pass).toBe(true);

      // Negative control: link lands on second duplicate (Section 3 of 4) instead of first -> must fail.
      const wrongDupPage = createDuplicateSpinePage({
        initialText: 'Test passes if clicking this link navigates to the first of three duplicate documents.',
        hyperlinkTargetSection: 3,
      });
      expect((await check.run(createCtx(wrongDupPage))).pass).toBe(false);

      // Negative control: stale frame on Section 4 -> must fail.
      const stalePage = createDuplicateSpinePage({
        initialText: 'Test passes if clicking this link navigates to the first of three duplicate documents.',
        staleFrameOnStep: 4,
      });
      expect((await check.run(createCtx(stalePage))).pass).toBe(false);
    }, 15_000);

    it('pkg-spine-duplicate-item-ui passes when all 3 duplicates bookmark and jump independently and fails if jumps collapse to Section 2', async () => {
      const check = await getCheck('pkg-spine-duplicate-item-ui');

      function createDuplicateUiPage(options: {
        collapseJumpsToFirstDuplicate?: boolean;
        alreadyBookmarkedOnSection?: number;
      } = {}) {
        let sec = 1;
        let marker: number | null = null;
        let panelVisible = false;
        const bookmarkedSections: number[] = [];

        const frame = createMockFrame((fnSource, arg) => {
          if (fnSource.includes('__kathaDupStep =') && !fnSource.includes('prevMarker')) {
            marker = typeof arg === 'number' ? arg : 1;
            return undefined;
          }
          if (fnSource.includes('prevMarker')) {
            return {
              text:
                sec === 1
                  ? 'Test passes if the reading system recognizes the following three identical documents independently in the UI.'
                  : 'This document occurs three times in the spine.',
              prevMarker: marker,
            };
          }
          return sec === 1
            ? 'Test passes if the reading system recognizes the following three identical documents independently in the UI.'
            : 'This document occurs three times in the spine.';
        });

        return createMockPage({
          frames: [frame],
          getSectionIndicator: () => `Section ${sec} of 4`,
          onNextSection: () => {
            sec = Math.min(4, sec + 1);
            marker = null;
          },
          getBookmarkPressed: () =>
            bookmarkedSections.includes(sec) || options.alreadyBookmarkedOnSection === sec ? 'true' : 'false',
          onBookmarkToggle: () => {
            if (!bookmarkedSections.includes(sec)) {
              bookmarkedSections.push(sec);
            }
          },
          isBookmarksPanelVisible: () => panelVisible,
          onBookmarksToggle: () => {
            panelVisible = !panelVisible;
          },
          getBookmarksCountText: () =>
            bookmarkedSections.length === 1 ? '1 bookmark' : `${bookmarkedSections.length} bookmarks`,
          getBookmarkJumpCount: () => bookmarkedSections.length,
          onBookmarkJumpClick: (index) => {
            const target = bookmarkedSections[index];
            if (target !== undefined) {
              sec = options.collapseJumpsToFirstDuplicate ? 2 : target;
              marker = null;
            }
          },
        });
      }

      expect((await check.run(createCtx(createDuplicateUiPage()))).pass).toBe(true);

      // Negative control: jumping to bookmark 2/3 collapses back to Section 2 of 4 -> must fail.
      expect(
        (await check.run(createCtx(createDuplicateUiPage({ collapseJumpsToFirstDuplicate: true })))).pass,
      ).toBe(false);

      // Negative control: duplicate Section 3 already shows bookmarked -> must fail.
      expect(
        (await check.run(createCtx(createDuplicateUiPage({ alreadyBookmarkedOnSection: 3 })))).pass,
      ).toBe(false);
    }, 15_000);
  });

  describe('fixed-layout (fxl, lay-fxl-*, lay-pp-*) checks', () => {
    function buildSolidPng(width: number, height: number, r: number, g: number, b: number): Buffer {
      const crcTable = new Uint32Array(256);
      for (let n = 0; n < 256; n += 1) {
        let c = n;
        for (let k = 0; k < 8; k += 1) {
          c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        crcTable[n] = c >>> 0;
      }
      const crc32 = (buf: Buffer) => {
        let c = 0xffffffff;
        for (let i = 0; i < buf.length; i += 1) {
          c = (crcTable[(c ^ (buf[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
        }
        return (c ^ 0xffffffff) >>> 0;
      };
      const makeChunk = (type: string, data: Buffer) => {
        const typeBuf = Buffer.from(type, 'ascii');
        const lenBuf = Buffer.alloc(4);
        lenBuf.writeUInt32BE(data.length, 0);
        const crcBuf = Buffer.alloc(4);
        crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
        return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
      };
      const ihdr = Buffer.alloc(13);
      ihdr.writeUInt32BE(width, 0);
      ihdr.writeUInt32BE(height, 4);
      ihdr[8] = 8; // bit depth
      ihdr[9] = 6; // RGBA
      const raw = Buffer.alloc(height * (1 + width * 4));
      for (let y = 0; y < height; y += 1) {
        const row = y * (1 + width * 4);
        raw[row] = 0; // filter None
        for (let x = 0; x < width; x += 1) {
          const p = row + 1 + x * 4;
          raw[p] = r;
          raw[p + 1] = g;
          raw[p + 2] = b;
          raw[p + 3] = 255;
        }
      }
      return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        makeChunk('IHDR', ihdr),
        makeChunk('IDAT', deflateSync(raw)),
        makeChunk('IEND', Buffer.alloc(0)),
      ]);
    }

    function createFxlFrame(opts: {
      url: string;
      box: BoundingBox;
      text: string;
      innerWidth: number;
      innerHeight: number;
      img?: {
        complete: boolean;
        naturalWidth: number;
        naturalHeight: number;
        width: number;
        height: number;
        src?: string;
      } | null;
      svgImage?: { href: string; width: number; height: number } | null;
      csp?: string;
      rootLocalName?: string;
    }): MockFrame {
      return createMockFrame(
        (fnSource) => {
          if (fnSource.includes('innerWidth')) {
            return { text: opts.text, innerWidth: opts.innerWidth, innerHeight: opts.innerHeight };
          }
          if (fnSource.includes('Content-Security-Policy')) {
            if (!opts.img) {
              return {
                hasImg: false,
                csp: opts.csp ?? '',
                rootLocalName: opts.rootLocalName ?? 'html',
                text: opts.text,
              };
            }
            return {
              hasImg: true,
              csp: opts.csp ?? '',
              rootLocalName: opts.rootLocalName ?? 'html',
              text: opts.text,
              src: opts.img.src ?? 'blob:http://127.0.0.1/image.png',
              complete: opts.img.complete,
              naturalWidth: opts.img.naturalWidth,
              naturalHeight: opts.img.naturalHeight,
              width: opts.img.width,
              height: opts.img.height,
            };
          }
          if (fnSource.includes('svg image')) {
            return opts.svgImage ?? null;
          }
          if (fnSource.includes('naturalWidth')) {
            return opts.img ?? null;
          }
          return opts.text;
        },
        opts.url,
        { box: opts.box },
      );
    }

    it('registers all 39 automatable FXL tests and excludes duplication validation tests', async () => {
      const mod = await loadChecksModule();
      const ids = new Set(mod.W3C_CHECKS.map((c) => c.id));
      expect(ids.has('fxl-page-spread-break')).toBe(true);
      expect(ids.has('fxl-page-spread-center')).toBe(true);
      expect(ids.has('lay-fxl-xhtml-icb_repeated-in-meta')).toBe(true);
      expect(ids.has('lay-fxl-xhtml-icb_device_sizes')).toBe(true);
      expect(ids.has('lay-pp-embedded-images')).toBe(true);
      expect(ids.has('lay-pp-embedded-images-svg')).toBe(true);
      expect(ids.has('lay-pp-images-in-spine')).toBe(true);
      expect(ids.has('lay-pp-images-mixed')).toBe(true);
      // Authoring/EPUBCheck validation tests must remain not_covered.
      expect(ids.has('fxl-layout-duplication')).toBe(false);
      expect(ids.has('lay-pp-layout-duplication')).toBe(false);
    });

    it('decodePngPixels and countMatchingPixels accurately decode synthetic PNG buffers', async () => {
      const mod = await loadChecksModule();
      const redPng = buildSolidPng(30, 30, 255, 0, 0);
      const whitePng = buildSolidPng(30, 30, 255, 255, 255);
      expect(mod.countMatchingPixels(redPng, (r, g, b) => r > 200 && g < 60 && b < 60).matches).toBe(900);
      expect(mod.countMatchingPixels(whitePng, (r, g, b) => r > 200 && g < 60 && b < 60).matches).toBe(0);
    });

    it('lay-fxl-layout-default passes when reflowable paginator reflows height and fails if fixed-layout or static', async () => {
      const check = await getCheck('lay-fxl-layout-default');
      let height = 500;
      const frame = createMockFrame((fnSource) => {
        if (fnSource.includes('getBoundingClientRect().height')) return height;
        return 'This test passes if this page renders as a reflowable document.';
      });
      const passPage = createMockPage({
        hasPaginator: true,
        hasFxl: false,
        frames: [frame],
        onSetViewportSize: (size) => {
          if (size.width <= 600) height = 900;
        },
      });
      expect((await check.run(createCtx(passPage))).pass).toBe(true);

      // Negative control: rendered in <foliate-fxl> -> must fail.
      const fxlPage = createMockPage({ hasPaginator: false, hasFxl: true, frames: [frame] });
      expect((await check.run(createCtx(fxlPage))).pass).toBe(false);
    }, 10_000);

    it('lay-fxl-layout-pre-paginated-spreads passes on flush 0px spread and fails when gap > 1.5px', async () => {
      const check = await getCheck('lay-fxl-layout-pre-paginated-spreads');
      const hostBox = { x: 280, y: 200, width: 720, height: 560 };
      const makeSpreadPage = (gapPx: number) => {
        let spreadIdx = 0;
        const spreads = [
          [createFxlFrame({ url: 'blob:p1', box: { x: 640, y: 360, width: 360, height: 240 }, text: 'Page 1', innerWidth: 900, innerHeight: 600 })],
          [
            createFxlFrame({ url: 'blob:p2', box: { x: 280, y: 360, width: 360, height: 240 }, text: 'Page 2', innerWidth: 900, innerHeight: 600 }),
            createFxlFrame({ url: 'blob:p3', box: { x: 640 + gapPx, y: 360, width: 360, height: 240 }, text: 'Page 3', innerWidth: 900, innerHeight: 600 }),
          ],
          [createFxlFrame({ url: 'blob:p4', box: { x: 280, y: 360, width: 360, height: 240 }, text: 'Page 4', innerWidth: 900, innerHeight: 600 })],
        ];
        return createMockPage({
          hasFxl: true,
          fxlHostBox: hostBox,
          getFrames: () => spreads[spreadIdx] ?? [],
          onKeyPress: (key) => {
            if (key === 'ArrowRight') spreadIdx = Math.min(spreads.length - 1, spreadIdx + 1);
          },
        });
      };

      expect((await check.run(createCtx(makeSpreadPage(0)))).pass).toBe(true);
      expect((await check.run(createCtx(makeSpreadPage(20)))).pass).toBe(false);
    }, 10_000);

    it('lay-fxl-spread-landscape and lay-fxl-spread-both verify portrait collapse vs persistence', async () => {
      const landCheck = await getCheck('lay-fxl-spread-landscape');
      const bothCheck = await getCheck('lay-fxl-spread-both');
      const hostBox = { x: 280, y: 200, width: 720, height: 560 };

      const makeOrientationPage = (collapseInPortrait: boolean) => {
        let spreadIdx = 0;
        let portrait = false;
        return createMockPage({
          hasFxl: true,
          fxlHostBox: hostBox,
          getFrames: () => {
            if (spreadIdx === 0) {
              return [createFxlFrame({ url: 'blob:p1', box: { x: 640, y: 360, width: 360, height: 240 }, text: 'Page 1', innerWidth: 900, innerHeight: 600 })];
            }
            if (portrait && collapseInPortrait) {
              return [createFxlFrame({ url: 'blob:p2', box: { x: 100, y: 300, width: 400, height: 266 }, text: 'Page 2', innerWidth: 900, innerHeight: 600 })];
            }
            return [
              createFxlFrame({ url: 'blob:p2', box: { x: 280, y: 360, width: 360, height: 240 }, text: 'Page 2', innerWidth: 900, innerHeight: 600 }),
              createFxlFrame({ url: 'blob:p3', box: { x: 640, y: 360, width: 360, height: 240 }, text: 'Page 3', innerWidth: 900, innerHeight: 600 }),
            ];
          },
          onKeyPress: (key) => {
            if (key === 'ArrowRight') spreadIdx = 1;
          },
          onSetViewportSize: (size) => {
            portrait = size.height > size.width;
          },
        });
      };

      expect((await landCheck.run(createCtx(makeOrientationPage(true)))).pass).toBe(true);
      expect((await landCheck.run(createCtx(makeOrientationPage(false)))).pass).toBe(false);
      expect((await bothCheck.run(createCtx(makeOrientationPage(false)))).pass).toBe(true);
      expect((await bothCheck.run(createCtx(makeOrientationPage(true)))).pass).toBe(false);
    }, 15_000);

    it('lay-fxl-xhtml-icb_repeated-in-meta passes when clipped (0 red pixels) and fails when unclipped', async () => {
      const check = await getCheck('lay-fxl-xhtml-icb_repeated-in-meta');
      const hostBox = { x: 280, y: 200, width: 720, height: 560 };
      const whitePng = buildSolidPng(30, 30, 255, 255, 255);
      const redPng = buildSolidPng(30, 30, 255, 0, 0);

      const makeIcbPage = (p2Width: number, p2Png: Buffer) => {
        let idx = 0;
        const frames = [
          [createFxlFrame({ url: 'blob:p1', box: { x: 640, y: 360, width: 360, height: 240 }, text: 'Page 1', innerWidth: 900, innerHeight: 600 })],
          [createFxlFrame({ url: 'blob:p2', box: { x: 280, y: 360, width: 360, height: 240 }, text: 'Page 2', innerWidth: p2Width, innerHeight: 600 })],
        ];
        return createMockPage({
          hasFxl: true,
          fxlHostBox: hostBox,
          getFrames: () => frames[idx] ?? [],
          onKeyPress: (key) => {
            if (key === 'ArrowRight') idx = 1;
          },
          onScreenshot: () => (idx === 0 ? whitePng : p2Png),
        });
      };

      expect((await check.run(createCtx(makeIcbPage(900, whitePng)))).pass).toBe(true);
      // Negative control: wrong ICB width (last-wins bug) -> must fail.
      expect((await check.run(createCtx(makeIcbPage(1000, whitePng)))).pass).toBe(false);
      // Negative control: unclipped red pixels on page 2 -> must fail.
      expect((await check.run(createCtx(makeIcbPage(900, redPng)))).pass).toBe(false);
    }, 10_000);

    it('lay-fxl-xhtml-icb_device_sizes passes on dynamic resize + red band and fails when stuck at static size', async () => {
      const check = await getCheck('lay-fxl-xhtml-icb_device_sizes');
      const redPng = buildSolidPng(30, 30, 255, 0, 0);

      const makeDevicePage = (reactive: boolean) => {
        let host = { x: 280, y: 200, width: 718, height: 564 };
        let frameSize = { width: 718, height: 564 };
        return createMockPage({
          hasFxl: true,
          getFxlHostBox: () => host,
          getFrames: () => [
            createFxlFrame({
              url: 'blob:p1',
              box: { x: 280, y: 200, width: frameSize.width, height: frameSize.height },
              text: 'Device sizes',
              innerWidth: frameSize.width,
              innerHeight: frameSize.height,
            }),
          ],
          onSetViewportSize: (size) => {
            host = { x: 0, y: 200, width: size.width === 600 ? 574 : 718, height: size.height - 236 };
            if (reactive) {
              frameSize = { width: host.width, height: host.height };
            }
          },
          onScreenshot: () => redPng,
        });
      };

      expect((await check.run(createCtx(makeDevicePage(true)))).pass).toBe(true);
      expect((await check.run(createCtx(makeDevicePage(false)))).pass).toBe(false);
    }, 10_000);

    it('lay-pp-embedded-images and lay-pp-embedded-images-svg pass on valid images and fail when unloaded or blank', async () => {
      const xhtmlCheck = await getCheck('lay-pp-embedded-images');
      const svgCheck = await getCheck('lay-pp-embedded-images-svg');
      const hostBox = { x: 280, y: 200, width: 720, height: 560 };
      const paintedPng = buildSolidPng(30, 30, 40, 80, 120);
      const blankWhitePng = buildSolidPng(30, 30, 255, 255, 255);

      const makeEmbeddedPage = (mode: 'xhtml' | 'svg', valid: boolean) => {
        let idx = 0;
        const spreads = [
          [
            createFxlFrame({
              url: 'blob:title',
              box: { x: 300, y: 200, width: 680, height: 560 },
              text: '',
              innerWidth: 1674,
              innerHeight: 1378,
              img: { complete: true, naturalWidth: 1674, naturalHeight: 1378, width: 680, height: 560 },
            }),
          ],
          [
            createFxlFrame({
              url: 'blob:a',
              box: { x: 280, y: 300, width: 360, height: 296 },
              text: '',
              innerWidth: 1674,
              innerHeight: 1378,
              img: mode === 'xhtml' ? { complete: valid, naturalWidth: valid ? 1674 : 0, naturalHeight: valid ? 1378 : 0, width: 360, height: 296 } : null,
              svgImage: mode === 'svg' ? { href: 'blob:http://127.0.0.1/a.png', width: 360, height: 296 } : null,
            }),
            createFxlFrame({
              url: 'blob:b',
              box: { x: 640, y: 300, width: 360, height: 296 },
              text: '',
              innerWidth: 1674,
              innerHeight: 1378,
              img: mode === 'xhtml' ? { complete: valid, naturalWidth: valid ? 1674 : 0, naturalHeight: valid ? 1378 : 0, width: 360, height: 296 } : null,
              svgImage: mode === 'svg' ? { href: 'blob:http://127.0.0.1/b.png', width: 360, height: 296 } : null,
            }),
          ],
        ];
        return createMockPage({
          hasFxl: true,
          fxlHostBox: hostBox,
          getFrames: () => spreads[idx] ?? [],
          onKeyPress: (key) => {
            if (key === 'ArrowRight') idx = 1;
          },
          onScreenshot: () => (valid ? paintedPng : blankWhitePng),
        });
      };

      expect((await xhtmlCheck.run(createCtx(makeEmbeddedPage('xhtml', true)))).pass).toBe(true);
      expect((await xhtmlCheck.run(createCtx(makeEmbeddedPage('xhtml', false)))).pass).toBe(false);
      expect((await svgCheck.run(createCtx(makeEmbeddedPage('svg', true)))).pass).toBe(true);
      expect((await svgCheck.run(createCtx(makeEmbeddedPage('svg', false)))).pass).toBe(false);
    }, 15_000);

    it('lay-pp-images-in-spine passes on CSP-wrapped spine PNGs and fails on missing CSP or fallback text', async () => {
      const check = await getCheck('lay-pp-images-in-spine');
      const hostBox = { x: 280, y: 200, width: 720, height: 560 };
      const paintedPng = buildSolidPng(30, 30, 40, 80, 120);
      const validCsp =
        "default-src 'none'; script-src 'none'; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; img-src blob: data:; style-src blob:; font-src blob: data:; media-src blob:";

      const makeSpineImgPage = (opts: { csp?: string; text?: string }) => {
        let idx = 0;
        const spreads = [
          [
            createFxlFrame({
              url: 'blob:title-png',
              box: { x: 640, y: 300, width: 360, height: 296 },
              text: opts.text ?? '',
              innerWidth: 1674,
              innerHeight: 1378,
              csp: opts.csp ?? validCsp,
              img: {
                complete: true,
                naturalWidth: 1674,
                naturalHeight: 1378,
                width: 360,
                height: 296,
                src: 'blob:http://127.0.0.1/title.png',
              },
            }),
          ],
          [
            createFxlFrame({
              url: 'blob:a-png',
              box: { x: 280, y: 300, width: 360, height: 296 },
              text: '',
              innerWidth: 1674,
              innerHeight: 1378,
              csp: validCsp,
              img: {
                complete: true,
                naturalWidth: 1674,
                naturalHeight: 1378,
                width: 360,
                height: 296,
                src: 'blob:http://127.0.0.1/a.png',
              },
            }),
            createFxlFrame({
              url: 'blob:b-png',
              box: { x: 640, y: 300, width: 360, height: 296 },
              text: '',
              innerWidth: 1674,
              innerHeight: 1378,
              csp: validCsp,
              img: {
                complete: true,
                naturalWidth: 1674,
                naturalHeight: 1378,
                width: 360,
                height: 296,
                src: 'blob:http://127.0.0.1/b.png',
              },
            }),
          ],
        ];
        return createMockPage({
          hasFxl: true,
          fxlHostBox: hostBox,
          getFrames: () => spreads[idx] ?? [],
          onKeyPress: (key) => {
            if (key === 'ArrowRight') idx = 1;
          },
          onScreenshot: () => paintedPng,
        });
      };

      expect((await check.run(createCtx(makeSpineImgPage({})))).pass).toBe(true);
      expect((await check.run(createCtx(makeSpineImgPage({ csp: '' })))).pass).toBe(false);
      expect((await check.run(createCtx(makeSpineImgPage({ text: 'A APPLE PIE fallback' })))).pass).toBe(false);
    }, 10_000);

    it('lay-pp-images-mixed passes on XHTML + direct spine PNG spreads and fails if spine PNGs render fallback text', async () => {
      const check = await getCheck('lay-pp-images-mixed');
      const hostBox = { x: 280, y: 200, width: 720, height: 560 };
      const paintedPng = buildSolidPng(30, 30, 40, 80, 120);
      const validCsp =
        "default-src 'none'; script-src 'none'; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; img-src blob: data:; style-src blob:; font-src blob: data:; media-src blob:";

      const makeMixedPage = (cFallbackText: string) => {
        let idx = 0;
        const spreads = [
          [
            createFxlFrame({
              url: 'blob:title',
              box: { x: 300, y: 200, width: 680, height: 560 },
              text: '',
              innerWidth: 1674,
              innerHeight: 1378,
              img: { complete: true, naturalWidth: 1674, naturalHeight: 1378, width: 680, height: 560 },
            }),
          ],
          [
            createFxlFrame({
              url: 'blob:a',
              box: { x: 280, y: 300, width: 360, height: 296 },
              text: '',
              innerWidth: 1674,
              innerHeight: 1378,
              img: { complete: true, naturalWidth: 1674, naturalHeight: 1378, width: 360, height: 296 },
            }),
            createFxlFrame({
              url: 'blob:b',
              box: { x: 640, y: 300, width: 360, height: 296 },
              text: '',
              innerWidth: 1674,
              innerHeight: 1378,
              img: { complete: true, naturalWidth: 1674, naturalHeight: 1378, width: 360, height: 296 },
            }),
          ],
          [
            createFxlFrame({
              url: 'blob:c-png',
              box: { x: 280, y: 300, width: 360, height: 296 },
              text: cFallbackText,
              innerWidth: 1674,
              innerHeight: 1378,
              csp: validCsp,
              img: {
                complete: true,
                naturalWidth: 1674,
                naturalHeight: 1378,
                width: 360,
                height: 296,
                src: 'blob:http://127.0.0.1/c.png',
              },
            }),
            createFxlFrame({
              url: 'blob:d-png',
              box: { x: 640, y: 300, width: 360, height: 296 },
              text: '',
              innerWidth: 1674,
              innerHeight: 1378,
              csp: validCsp,
              img: {
                complete: true,
                naturalWidth: 1674,
                naturalHeight: 1378,
                width: 360,
                height: 296,
                src: 'blob:http://127.0.0.1/d.png',
              },
            }),
          ],
          [
            createFxlFrame({
              url: 'blob:e',
              box: { x: 280, y: 300, width: 360, height: 296 },
              text: '',
              innerWidth: 1674,
              innerHeight: 1378,
              img: { complete: true, naturalWidth: 1674, naturalHeight: 1378, width: 360, height: 296 },
            }),
            createFxlFrame({
              url: 'blob:f',
              box: { x: 640, y: 300, width: 360, height: 296 },
              text: '',
              innerWidth: 1674,
              innerHeight: 1378,
              img: { complete: true, naturalWidth: 1674, naturalHeight: 1378, width: 360, height: 296 },
            }),
          ],
        ];
        return createMockPage({
          hasFxl: true,
          fxlHostBox: hostBox,
          getFrames: () => spreads[idx] ?? [],
          onKeyPress: (key) => {
            if (key === 'ArrowRight') idx = Math.min(idx + 1, spreads.length - 1);
          },
          onScreenshot: () => paintedPng,
        });
      };

      expect((await check.run(createCtx(makeMixedPage('')))).pass).toBe(true);
      expect((await check.run(createCtx(makeMixedPage('Fallback text for C')))).pass).toBe(false);
    }, 10_000);

    it('lay-fxl-orientation-default passes when stage stays unrotated and upright in landscape and portrait, and fails if rotated', async () => {
      const check = await getCheck('lay-fxl-orientation-default');
      const landscapeHost = { x: 280, y: 200, width: 720, height: 560 };
      const portraitHost = { x: 24, y: 120, width: 552, height: 820 };

      const makePage = (rotateInPortrait: boolean) => {
        let portrait = false;
        return createMockPage({
          hasFxl: true,
          getFxlHostBox: () => (portrait ? portraitHost : landscapeHost),
          getFxlTransform: () => (portrait && rotateInPortrait ? 'matrix(0, 1, -1, 0, -100, 100)' : 'none'),
          getFrames: () => [
            createFxlFrame({
              url: 'blob:p1',
              box: portrait
                ? rotateInPortrait
                  ? { x: 150, y: 260, width: 300, height: 450 }
                  : { x: 75, y: 380, width: 450, height: 300 }
                : { x: 340, y: 280, width: 600, height: 400 },
              text: 'Page 1',
              innerWidth: 900,
              innerHeight: 600,
            }),
          ],
          onSetViewportSize: (size) => {
            portrait = size.height > size.width;
          },
        });
      };

      expect((await check.run(createCtx(makePage(false)))).pass).toBe(true);
      expect((await check.run(createCtx(makePage(true)))).pass).toBe(false);

      // Transient pre-ResizeObserver landscape frame box after portrait resize settles and passes
      let portraitPolls = 0;
      let transientPortrait = false;
      const transientPage = createMockPage({
        hasFxl: true,
        getFxlHostBox: () => (transientPortrait ? portraitHost : landscapeHost),
        getFxlTransform: () => 'none',
        getFrames: () => {
          if (transientPortrait) portraitPolls += 1;
          return [
            createFxlFrame({
              url: 'blob:p1',
              box: transientPortrait
                ? portraitPolls < 3
                  ? { x: 300, y: 419, width: 359, height: 239 }
                  : { x: 24, y: 348, width: 552, height: 368 }
                : { x: 640, y: 411, width: 359, height: 239 },
              text: 'Page 1',
              innerWidth: 900,
              innerHeight: 600,
            }),
          ];
        },
        onSetViewportSize: (size) => {
          transientPortrait = size.height > size.width;
        },
      });
      expect((await check.run(createCtx(transientPage))).pass).toBe(true);
      expect(portraitPolls).toBeGreaterThanOrEqual(3);

      // Persistently clipped portrait frame still fails with clipping detail
      let clippedPortrait = false;
      const clippedPage = createMockPage({
        hasFxl: true,
        getFxlHostBox: () => (clippedPortrait ? portraitHost : landscapeHost),
        getFxlTransform: () => 'none',
        getFrames: () => [
          createFxlFrame({
            url: 'blob:p1',
            box: clippedPortrait
              ? { x: 300, y: 419, width: 359, height: 239 }
              : { x: 640, y: 411, width: 359, height: 239 },
            text: 'Page 1',
            innerWidth: 900,
            innerHeight: 600,
          }),
        ],
        onSetViewportSize: (size) => {
          clippedPortrait = size.height > size.width;
        },
      });
      const clippedResult = await check.run(createCtx(clippedPage));
      expect(clippedResult.pass).toBe(false);
      expect(clippedResult.detail).toContain('clipped outside host box in portrait');
    }, 10_000);

    it('lay-fxl-orientation-landscape passes on 90deg rotation with swapped unclipped geometry in portrait and restores upright in landscape, and fails if unrotated or clipped', async () => {
      const check = await getCheck('lay-fxl-orientation-landscape');
      const landscapeHost = { x: 280, y: 200, width: 720, height: 560 };
      const portraitHost = { x: 24, y: 120, width: 552, height: 820 };

      const makePage = (mode: 'pass' | 'unrotated' | 'clipped') => {
        let portrait = false;
        return createMockPage({
          hasFxl: true,
          getFxlHostBox: () => (portrait ? portraitHost : landscapeHost),
          getFxlTransform: () =>
            portrait && mode !== 'unrotated' ? 'matrix(0, 1, -1, 0, -134, 134)' : 'none',
          getFrames: () => [
            createFxlFrame({
              url: 'blob:p1',
              box: portrait
                ? mode === 'unrotated'
                  ? { x: 75, y: 380, width: 450, height: 300 }
                  : mode === 'clipped'
                    ? { x: 10, y: 100, width: 400, height: 600 }
                    : { x: 150, y: 305, width: 300, height: 450 }
                : { x: 340, y: 280, width: 600, height: 400 },
              text: 'Page 1',
              innerWidth: 900,
              innerHeight: 600,
            }),
          ],
          onSetViewportSize: (size) => {
            portrait = size.height > size.width;
          },
        });
      };

      expect((await check.run(createCtx(makePage('pass')))).pass).toBe(true);
      expect((await check.run(createCtx(makePage('unrotated')))).pass).toBe(false);
      expect((await check.run(createCtx(makePage('clipped')))).pass).toBe(false);
    }, 10_000);

    it('lay-viewport-meta-prop passes on uniform 4 pages with working zoom controls and fails when zoom is blocked', async () => {
      const check = await getCheck('lay-viewport-meta-prop');
      const hostBox = { x: 280, y: 200, width: 720, height: 560 };

      const makePage = (workingZoom: boolean) => {
        let spreadIdx = 0;
        let zoomAttr = 'fit-page';
        const getScaleWidth = () => {
          if (!workingZoom) return 360;
          if (zoomAttr === '1.25') return 1125;
          if (zoomAttr === '1') return 900;
          return 360;
        };
        const getSpread = () => {
          const w = getScaleWidth();
          const h = Math.round((w * 2) / 3);
          if (spreadIdx === 0) {
            return [createFxlFrame({ url: 'blob:p1', box: { x: 640, y: 200, width: w, height: h }, text: 'Page 1', innerWidth: 900, innerHeight: 600 })];
          }
          if (spreadIdx === 1) {
            return [
              createFxlFrame({ url: 'blob:p2', box: { x: 280, y: 200, width: w, height: h }, text: 'Page 2', innerWidth: 900, innerHeight: 600 }),
              createFxlFrame({ url: 'blob:p3', box: { x: 640, y: 200, width: w, height: h }, text: 'Page 3', innerWidth: 900, innerHeight: 600 }),
            ];
          }
          return [createFxlFrame({ url: 'blob:p4', box: { x: 280, y: 200, width: w, height: h }, text: 'Page 4', innerWidth: 900, innerHeight: 600 })];
        };
        return createMockPage({
          hasFxl: true,
          fxlHostBox: hostBox,
          getFrames: getSpread,
          onKeyPress: (key) => {
            if (key === 'ArrowRight' && spreadIdx < 2) spreadIdx += 1;
          },
          getFxlZoomAttr: () => zoomAttr,
          onZoomClick: (selector) => {
            if (!workingZoom) return;
            if (selector === '#fxl-zoom-in') zoomAttr = '1.25';
            else if (selector === '#fxl-zoom-out') zoomAttr = '1';
            else if (selector === '#fxl-zoom-reset') zoomAttr = 'fit-page';
          },
        });
      };

      expect((await check.run(createCtx(makePage(true)))).pass).toBe(true);
      expect((await check.run(createCtx(makePage(false)))).pass).toBe(false);
    }, 10_000);
  });

  describe('pss-support and pss-support_ignore-title', () => {
    it('pss-support passes when clicking #the_note opens #footnote-dialog with expected text and fails otherwise', async () => {
      const check = await getCheck('pss-support');

      const makePage = (mode: 'pass' | 'no-dialog' | 'wrong-text') => {
        let dialogOpen = false;
        let dialogBody = '';
        const frame = createMockFrame(
          () => 'This Reading System supports structural semantics if a text appears as a footnote.',
          'blob:http://127.0.0.1/content_001.xhtml',
          {
            onLinkClick: (selector) => {
              if (selector === 'a[href="#the_note"]' && mode !== 'no-dialog') {
                dialogOpen = true;
                dialogBody =
                  mode === 'pass'
                    ? 'This text is meant to appear as a footnote.'
                    : 'Unexpected footnote body.';
              }
            },
          },
        );
        return createMockPage({
          frames: [frame],
          isFootnoteDialogVisible: () => dialogOpen,
          getFootnoteDialogBody: () => dialogBody,
        });
      };

      expect((await check.run(createCtx(makePage('pass')))).pass).toBe(true);
      expect((await check.run(createCtx(makePage('wrong-text')))).pass).toBe(false);
      expect((await check.run(createCtx(makePage('no-dialog')))).pass).toBe(false);
    }, 10_000);

    it('pss-support_ignore-title passes when page 1 opens footnote and page 2 stays hidden, and fails if page 2 leaks title', async () => {
      const check = await getCheck('pss-support_ignore-title');

      const makePage = (mode: 'pass' | 'page1-missing' | 'page2-leaks-title') => {
        let pageIdx = 0;
        let dialogOpen = false;
        let dialogBody = '';
        const frame1 = createMockFrame(
          () =>
            'This Reading System supports structural semantics if a text appears as a footnote when clicking on this link.',
          'blob:http://127.0.0.1/content_001.xhtml',
          {
            onLinkClick: (selector) => {
              if (selector === 'a[href="#the_note"]' && mode !== 'page1-missing') {
                dialogOpen = true;
                dialogBody = 'This text is meant to appear as a footnote.';
              }
            },
          },
        );
        const frame2 = createMockFrame(
          () => 'The test passes if no footnote appears on this page when clicking on this link.',
          'blob:http://127.0.0.1/content_002.xhtml',
          {
            onLinkClick: (selector) => {
              if (selector === 'a[href="#the_note"]' && mode === 'page2-leaks-title') {
                dialogOpen = true;
                dialogBody = 'Ignore structural semantics on title — title set as a footnote';
              }
            },
          },
        );
        return createMockPage({
          getFrames: () => [pageIdx === 0 ? frame1 : frame2],
          isFootnoteDialogVisible: () => dialogOpen,
          getFootnoteDialogBody: () => dialogBody,
          onFootnoteClose: () => {
            dialogOpen = false;
          },
          onNextSection: () => {
            pageIdx = 1;
          },
        });
      };

      expect((await check.run(createCtx(makePage('pass')))).pass).toBe(true);
      expect((await check.run(createCtx(makePage('page2-leaks-title')))).pass).toBe(false);
      expect((await check.run(createCtx(makePage('page1-missing')))).pass).toBe(false);
    }, 10_000);
  });

  describe('pub-external-links', () => {
    it('passes when clicking the https:// link gates a real popup behind confirmation with window.opener === null, closes the popup, and fails on regressions', async () => {
      const check = await getCheck('pub-external-links');
      const expectedUrl = 'https://www.w3.org/TR/epub-rs-33/#sec-epub-rs-external-links';

      expect(
        (check as unknown as { syntheticDocumentUrls?: string[] }).syntheticDocumentUrls,
      ).toEqual([expectedUrl]);

      const makeMockPopup = (popupUrl: string, openerIsNull: boolean) => {
        let closed = false;
        return {
          url: () => popupUrl,
          waitForLoadState: async () => undefined,
          evaluate: async (fn: unknown) => {
            const src = String(fn);
            if (src.includes('window.opener')) {
              return openerIsNull;
            }
            return null;
          },
          close: async () => {
            closed = true;
          },
          isClosed: () => closed,
        };
      };

      const runMode = async (
        mode:
          | 'pass'
          | 'no-dialog'
          | 'early-popup'
          | 'popup-on-cancel'
          | 'no-popup'
          | 'wrong-url'
          | 'non-null-opener',
      ) => {
        let dialogOpen = false;
        let dialogUrl = '';
        const createdPopups: Array<ReturnType<typeof makeMockPopup>> = [];
        let pageRef: ReturnType<typeof createMockPage>;

        const spawnPopup = (popupUrl: string, openerIsNull: boolean) => {
          const popup = makeMockPopup(popupUrl, openerIsNull);
          createdPopups.push(popup);
          pageRef.emitPopup(popup);
        };

        const frame = createMockFrame(
          () => 'Test passes if the following link opens in a new browser instance after asking the reader consent.',
          'blob:http://127.0.0.1/content_001.xhtml',
          {
            onLinkClick: (selector) => {
              if (selector === `a[href="${expectedUrl}"]` && mode !== 'no-dialog') {
                dialogOpen = true;
                dialogUrl = expectedUrl;
                if (mode === 'early-popup') {
                  spawnPopup(expectedUrl, true);
                }
              }
            },
          },
        );

        pageRef = createMockPage({
          frames: [frame],
          isExternalLinkDialogVisible: () => dialogOpen,
          getExternalLinkDialogUrl: () => dialogUrl,
          onExternalLinkCancel: () => {
            dialogOpen = false;
            if (mode === 'popup-on-cancel') {
              spawnPopup(expectedUrl, true);
            }
          },
          onExternalLinkConfirm: () => {
            dialogOpen = false;
            if (mode === 'no-popup') return;
            const targetUrl = mode === 'wrong-url' ? 'https://example.org/other' : expectedUrl;
            const openerIsNull = mode !== 'non-null-opener';
            spawnPopup(targetUrl, openerIsNull);
          },
        });

        const result = await check.run(createCtx(pageRef));
        return { result, createdPopups };
      };

      const passRun = await runMode('pass');
      expect(passRun.result.pass).toBe(true);
      expect(passRun.createdPopups).toHaveLength(1);
      expect(passRun.createdPopups[0]?.isClosed()).toBe(true);

      const earlyRun = await runMode('early-popup');
      expect(earlyRun.result.pass).toBe(false);
      expect(earlyRun.createdPopups[0]?.isClosed()).toBe(true);

      const cancelRun = await runMode('popup-on-cancel');
      expect(cancelRun.result.pass).toBe(false);
      expect(cancelRun.createdPopups[0]?.isClosed()).toBe(true);

      expect((await runMode('no-popup')).result.pass).toBe(false);
      expect((await runMode('wrong-url')).result.pass).toBe(false);
      expect((await runMode('non-null-opener')).result.pass).toBe(false);
      expect((await runMode('no-dialog')).result.pass).toBe(false);
    }, 10_000);

    it('does not register pub-external-links_consent in W3C_CHECKS (counted as not_covered)', async () => {
      const mod = await loadChecksModule();
      expect(mod.W3C_CHECKS.some((c) => c.id === 'pub-external-links_consent')).toBe(false);
    });
  });

  describe('mol-timing-synchronization_svg and mol-timing-synchronization_svg-fxl', () => {
    for (const { id, expectFxl } of [
      { id: 'mol-timing-synchronization_svg', expectFxl: false },
      { id: 'mol-timing-synchronization_svg-fxl', expectFxl: true },
    ] as const) {
      it(`${id} passes on full SVG media overlay lifecycle with live audio progression and fails when SVG styling, audio progression, root class, or engine is missing`, async () => {
        const check = await getCheck(id);

        const makePage = (
          mode:
            | 'pass'
            | 'paused-audio'
            | 'stalled-audio'
            | 'missing-import-css'
            | 'missing-svg-pb-class'
            | 'missing-fxl'
            | 'stale-stop',
        ) => {
          let onSvgSection = false;
          let playing = false;
          let activeId: 'first' | 'second' | null = null;
          let pollCount = 0;
          let seekCalls = 0;

          const introFrame = createMockFrame(() => false, 'blob:http://127.0.0.1/content_001.xhtml');
          const svgFrame = createMockFrame((fnSource: string, arg?: unknown) => {
            if (fnSource.includes('svg.contains(excerpt)')) {
              return true;
            }
            if (fnSource.includes('hasSvg:')) {
              return {
                hasSvg: true,
                width: 360,
                height: 110,
                fontSize: mode === 'missing-import-css' ? '16px' : '5px',
                fill: 'rgb(0, 0, 0)',
              };
            }
            if (fnSource.includes('firstStillActive')) {
              const targetId = arg as string | null;
              if (!activeId || (targetId && activeId !== targetId)) return null;
              return {
                id: activeId,
                classes: ['-epub-media-overlay-active', 'active-item'],
                htmlClasses: ['rendered-with-mo'],
                svgClasses: mode === 'missing-svg-pb-class' ? [] : ['rendered-with-mo'],
                bg: 'rgb(251, 244, 239)',
                textFontWeight: '700',
                firstStillActive: false,
                hasReadAloudAttr: false,
              };
            }
            if (fnSource.includes('hasSvgPb')) {
              if (mode === 'stale-stop') return false;
              return !playing && activeId === null;
            }
            return null;
          }, 'blob:http://127.0.0.1/mobydick.svg');

          const page = createMockPage({
            hasFxl: expectFxl && mode !== 'missing-fxl',
            getFrames: () => (onSvgSection ? [svgFrame] : [introFrame]),
            onNextSection: () => {
              onSvgSection = true;
            },
            isReadAloudPressed: () => playing,
            onReadAloudToggle: () => {
              playing = true;
              activeId = 'first';
            },
            onReadAloudStop: () => {
              playing = false;
              activeId = null;
            },
            getMolAudioLatest: () => {
              pollCount += 1;
              return {
                count: 1,
                src: 'blob:http://127.0.0.1/mobydick.mp3',
                readyState: 4,
                duration: 87.85,
                currentTime: mode === 'stalled-audio' ? 30 : 30 + pollCount * 0.1,
                paused: mode === 'paused-audio',
                ended: false,
                decodedBytes: 4096,
                error: null,
              };
            },
            onMolAudioSeek: () => {
              seekCalls += 1;
              activeId = 'second';
              return true;
            },
          });

          return { page, getSeekCalls: () => seekCalls };
        };

        const passCase = makePage('pass');
        const pausedCase = makePage('paused-audio');
        const stalledCase = makePage('stalled-audio');
        const missingCssCase = makePage('missing-import-css');
        const missingPbCase = makePage('missing-svg-pb-class');
        const staleStopCase = makePage('stale-stop');
        const missingFxlCase = expectFxl ? makePage('missing-fxl') : null;

        const [passRes, pausedRes, stalledRes, missingCssRes, missingPbRes, staleStopRes, missingFxlRes] =
          await Promise.all([
            check.run(createCtx(passCase.page)),
            check.run(createCtx(pausedCase.page)),
            check.run(createCtx(stalledCase.page)),
            check.run(createCtx(missingCssCase.page)),
            check.run(createCtx(missingPbCase.page)),
            check.run(createCtx(staleStopCase.page)),
            missingFxlCase ? check.run(createCtx(missingFxlCase.page)) : Promise.resolve(null),
          ]);

        expect(passRes.pass).toBe(true);
        expect(passCase.getSeekCalls()).toBe(1);
        expect(pausedRes.pass).toBe(false);
        expect(pausedRes.detail).toContain('"paused":true');
        expect(pausedCase.getSeekCalls()).toBe(0);
        expect(stalledRes.pass).toBe(false);
        expect(stalledRes.detail).toContain('"currentTime":30');
        expect(stalledCase.getSeekCalls()).toBe(0);
        expect(missingCssRes.pass).toBe(false);
        expect(missingPbRes.pass).toBe(false);
        expect(staleStopRes.pass).toBe(false);
        if (missingFxlRes) {
          expect(missingFxlRes.pass).toBe(false);
        }
      }, 15_000);
    }
  });

  describe('Media Overlays XHTML, FXL, multi-audio, multi-document, and navigation factories', () => {
    it('registers all eleven core mol-* checks under group mol', async () => {
      const mod = await loadChecksModule();
      const expectedIds = [
        'mol-timing-synchronization',
        'mol-timing-synchronization_fxl',
        'mol-timing-synchronization_multiple_audio',
        'mol-timing-synchronization_multiple_audio-fxl',
        'mol-support_xhtml',
        'mol-support_xhtml-fxl',
        'mol-support_xhtml-load',
        'mol-support_xhtml-load-fxl',
        'mol-support_xhtml-load-next',
        'mol-support_xhtml-load-next-fxl',
        'mol-navigation',
      ];
      for (const id of expectedIds) {
        const entry = mod.W3C_CHECKS.find((c) => c.id === id);
        expect(entry, `missing ${id}`).toBeDefined();
        expect(entry?.group).toBe('mol');
      }
    });

    for (const { id, expectFxl, activeClass, playbackClass } of [
      { id: 'mol-timing-synchronization', expectFxl: false, activeClass: null, playbackClass: null },
      { id: 'mol-support_xhtml', expectFxl: false, activeClass: 'active-item', playbackClass: 'rendered-with-mo' },
      { id: 'mol-support_xhtml-fxl', expectFxl: true, activeClass: 'active-item', playbackClass: 'rendered-with-mo' },
    ] as const) {
      it(`${id} passes on real audio progression + automatic highlight transition + clean stop, and fails on stalled audio, manual-only transition, or missing class/engine`, async () => {
        const check = await getCheck(id);

        const makePage = (
          mode: 'pass' | 'stalled-audio' | 'no-transition' | 'manual-only' | 'missing-fxl' | 'missing-class',
        ) => {
          let onExcerpt = false;
          let playing = false;
          let activeId: string | null = null;
          let pollCount = 0;
          let readAloudNextClicks = 0;

          const introFrame = createMockFrame(() => false, 'blob:http://127.0.0.1/content_001.xhtml');
          const excerptFrame = createMockFrame((fnSource: string) => {
            if (fnSource.includes("getElementById('mobyexcerpt')")) return true;
            if (fnSource.includes('hasSvgPb')) return !playing && activeId === null;
            if (fnSource.includes('.-epub-media-overlay-active')) {
              if (!activeId) return null;
              const classes = ['-epub-media-overlay-active'];
              if (activeClass && mode !== 'missing-class') classes.push(activeClass);
              const htmlClasses = playbackClass && mode !== 'missing-class' ? [playbackClass] : [];
              return {
                id: activeId,
                text: activeId === 'c01w00001' ? 'Call' : 'me',
                docText: 'Call me Ishmael.',
                classes,
                htmlClasses,
                bg: 'rgb(13, 146, 95)',
                color: 'rgb(241, 241, 220)',
                hasReadAloudAttr: false,
              };
            }
            return null;
          }, 'blob:http://127.0.0.1/mobydick.xhtml');

          const page = createMockPage({
            hasFxl: expectFxl && mode !== 'missing-fxl',
            getFrames: () => (onExcerpt ? [excerptFrame] : [introFrame]),
            onNextSection: () => {
              onExcerpt = true;
            },
            isReadAloudPressed: () => playing,
            onReadAloudToggle: () => {
              playing = true;
              activeId = 'c01w00001';
            },
            onReadAloudNext: () => {
              readAloudNextClicks += 1;
              if (mode !== 'no-transition') {
                activeId = 'c01w00002';
              }
            },
            onReadAloudStop: () => {
              playing = false;
              activeId = null;
            },
            getMolAudioLatest: () => {
              pollCount += 1;
              if (pollCount >= 2 && mode !== 'no-transition' && mode !== 'manual-only') {
                activeId = 'c01w00002';
              }
              return {
                count: 1,
                src: 'blob:http://127.0.0.1/mobydick.mp4',
                readyState: 4,
                duration: 182,
                currentTime: mode === 'stalled-audio' ? 29.27 : 29.27 + pollCount * 0.1,
                paused: false,
                ended: false,
                decodedBytes: 2048,
                error: null,
              };
            },
          });

          return { page, getReadAloudNextClicks: () => readAloudNextClicks };
        };

        const passCase = makePage('pass');
        const stalledCase = makePage('stalled-audio');
        const noTransCase = makePage('no-transition');
        const manualOnlyCase = makePage('manual-only');
        const missingClassCase = activeClass ? makePage('missing-class') : null;
        const missingFxlCase = expectFxl ? makePage('missing-fxl') : null;

        const [passRes, stalledRes, noTransRes, manualOnlyRes, missingClassRes, missingFxlRes] = await Promise.all([
          check.run(createCtx(passCase.page)),
          check.run(createCtx(stalledCase.page)),
          check.run(createCtx(noTransCase.page)),
          check.run(createCtx(manualOnlyCase.page)),
          missingClassCase ? check.run(createCtx(missingClassCase.page)) : Promise.resolve(null),
          missingFxlCase ? check.run(createCtx(missingFxlCase.page)) : Promise.resolve(null),
        ]);

        expect(passRes.pass).toBe(true);
        expect(stalledRes.pass).toBe(false);
        expect(noTransRes.pass).toBe(false);
        expect(manualOnlyRes.pass).toBe(false);
        expect(manualOnlyRes.detail).toContain('automatically transition');
        expect(manualOnlyCase.getReadAloudNextClicks()).toBe(0);
        if (missingClassRes) expect(missingClassRes.pass).toBe(false);
        if (missingFxlRes) expect(missingFxlRes.pass).toBe(false);
      }, 20_000);
    }

    it('mol-timing-synchronization_fxl passes across page_001 -> page_002 -> page_003 and fails if page_003 never activates or FXL is missing', async () => {
      const check = await getCheck('mol-timing-synchronization_fxl');

      const makePage = (mode: 'pass' | 'stuck-page2' | 'missing-fxl') => {
        let onPages = false;
        let playing = false;
        let activeId: 'first' | 'second' | 'third' | null = null;
        let pollCount = 0;

        const makeMolFrame = (pageId: 'first' | 'second' | 'third', url: string) =>
          createMockFrame(
            (fnSource: string, arg?: unknown) => {
              if (fnSource.includes('document.getElementById(id)')) return arg === pageId;
              if (fnSource.includes('hasSvgPb')) return !playing && activeId === null;
              if (fnSource.includes('.-epub-media-overlay-active')) {
                if (activeId !== pageId) return null;
                return {
                  id: pageId,
                  classes: ['-epub-media-overlay-active', 'active-item'],
                  htmlClasses: ['rendered-with-mo'],
                  bg: 'rgb(13, 146, 95)',
                  color: 'rgb(241, 241, 220)',
                  hasReadAloudAttr: false,
                };
              }
              return null;
            },
            url,
            { box: { x: 100, y: 100, width: 500, height: 350 } },
          );

        const intro = createMockFrame(() => false, 'blob:http://127.0.0.1/content_001.xhtml');
        const p1 = makeMolFrame('first', 'blob:http://127.0.0.1/page_001.xhtml');
        const p2 = makeMolFrame('second', 'blob:http://127.0.0.1/page_002.xhtml');
        const p3 = makeMolFrame('third', 'blob:http://127.0.0.1/page_003.xhtml');

        return createMockPage({
          hasFxl: mode !== 'missing-fxl',
          getFrames: () => {
            if (!onPages) return [intro];
            if (activeId === 'third') return [p3];
            return [p1, p2];
          },
          onNextSection: () => {
            onPages = true;
          },
          isReadAloudPressed: () => playing,
          onReadAloudToggle: () => {
            playing = true;
            activeId = 'first';
          },
          onReadAloudStop: () => {
            playing = false;
            activeId = null;
          },
          getMolAudioLatest: () => {
            pollCount += 1;
            return {
              count: 1,
              src: 'blob:http://127.0.0.1/mobydick.mp3',
              readyState: 4,
              duration: 87.85,
              currentTime: 29.3 + pollCount * 0.1,
              paused: false,
              ended: false,
              decodedBytes: 2048,
              error: null,
            };
          },
          onMolAudioSeek: (t) => {
            if (t >= 50.5) {
              if (mode !== 'stuck-page2') activeId = 'third';
            } else if (t >= 44.8) {
              activeId = 'second';
            }
            return true;
          },
        });
      };

      expect((await check.run(createCtx(makePage('pass')))).pass).toBe(true);
      expect((await check.run(createCtx(makePage('stuck-page2')))).pass).toBe(false);
      expect((await check.run(createCtx(makePage('missing-fxl')))).pass).toBe(false);
    }, 20_000);

    for (const { id, expectFxl } of [
      { id: 'mol-timing-synchronization_multiple_audio', expectFxl: false },
      { id: 'mol-timing-synchronization_multiple_audio-fxl', expectFxl: true },
    ] as const) {
      it(`${id} passes on track 1 -> track 2 transition and fails when second audio resource does not change`, async () => {
        const check = await getCheck(id);

        const makePage = (mode: 'pass' | 'same-src' | 'missing-fxl') => {
          let onExcerpt = false;
          let playing = false;
          let activeId: 'first' | 'third' | 'fourth' | null = null;
          let trackCount = 1;
          let trackSrc = 'blob:http://127.0.0.1/mobydick_1.mp3';
          let pollCount = 0;

          const intro = createMockFrame(() => false, 'blob:http://127.0.0.1/content_001.xhtml');
          const excerpt = createMockFrame((fnSource: string) => {
            if (fnSource.includes("getElementById('mobyexcerpt')")) return true;
            if (fnSource.includes('hasSvgPb')) return !playing && activeId === null;
            if (fnSource.includes('.-epub-media-overlay-active')) {
              if (!activeId) return null;
              return {
                id: activeId,
                classes: ['-epub-media-overlay-active', 'active-item'],
                htmlClasses: ['rendered-with-mo'],
                bg: 'rgb(13, 146, 95)',
                color: 'rgb(241, 241, 220)',
                hasReadAloudAttr: false,
              };
            }
            return null;
          }, 'blob:http://127.0.0.1/mobydick.xhtml');

          return createMockPage({
            hasFxl: expectFxl && mode !== 'missing-fxl',
            getFrames: () => (onExcerpt ? [excerpt] : [intro]),
            onNextSection: () => {
              onExcerpt = true;
            },
            isReadAloudPressed: () => playing,
            onReadAloudToggle: () => {
              playing = true;
              activeId = 'first';
            },
            onReadAloudStop: () => {
              playing = false;
              activeId = null;
            },
            getMolAudioLatest: () => {
              pollCount += 1;
              return {
                count: trackCount,
                src: trackSrc,
                readyState: 4,
                duration: 87.85,
                currentTime: (trackCount === 1 ? 29.3 : 0.05) + pollCount * 0.1,
                paused: false,
                ended: false,
                decodedBytes: 2048,
                error: null,
              };
            },
            onMolAudioSeek: (t) => {
              if (t >= 87.9) {
                activeId = 'fourth';
                if (mode !== 'same-src') {
                  trackCount = 2;
                  trackSrc = 'blob:http://127.0.0.1/mobydick_2.mp3';
                }
              } else if (t >= 50.5) {
                activeId = 'third';
              }
              return true;
            },
          });
        };

        expect((await check.run(createCtx(makePage('pass')))).pass).toBe(true);
        expect((await check.run(createCtx(makePage('same-src')))).pass).toBe(false);
        if (expectFxl) {
          expect((await check.run(createCtx(makePage('missing-fxl')))).pass).toBe(false);
        }
      }, 20_000);
    }

    for (const { id, expectFxl, separateSmil } of [
      { id: 'mol-support_xhtml-load', expectFxl: false, separateSmil: false },
      { id: 'mol-support_xhtml-load-fxl', expectFxl: true, separateSmil: false },
      { id: 'mol-support_xhtml-load-next', expectFxl: false, separateSmil: true },
      { id: 'mol-support_xhtml-load-next-fxl', expectFxl: true, separateSmil: true },
    ] as const) {
      it(`${id} passes on cross-document handoff and fails when doc2 never activates`, async () => {
        const check = await getCheck(id);

        const makePage = (mode: 'pass' | 'no-doc2' | 'missing-fxl') => {
          let section = 0;
          let playing = false;
          let activeId: string | null = null;
          let trackCount = 1;
          let baseTime = 29.3;
          let pollCount = 0;

          const intro = createMockFrame(() => false, 'blob:http://127.0.0.1/content_001.xhtml');
          const doc1 = createMockFrame((fnSource: string, arg?: unknown) => {
            if (fnSource.includes('document.getElementById(id)')) return arg === 'c01s0008';
            if (fnSource.includes('hasSvgPb')) return !playing && activeId === null;
            if (fnSource.includes('.-epub-media-overlay-active')) {
              if (!activeId || section !== 1) return null;
              return {
                id: activeId,
                text: 'Call me Ishmael.',
                docText: 'Call me Ishmael.',
                classes: ['-epub-media-overlay-active', 'active-item'],
                htmlClasses: ['rendered-with-mo'],
                bg: 'rgb(13, 146, 95)',
                color: 'rgb(241, 241, 220)',
                hasReadAloudAttr: false,
              };
            }
            return null;
          }, 'blob:http://127.0.0.1/mobydick_1.xhtml');

          const doc2 = createMockFrame((fnSource: string, arg?: unknown) => {
            if (fnSource.includes('document.getElementById(id)')) return arg === 'c01p0002';
            if (fnSource.includes('hasSvgPb')) return !playing && activeId === null;
            if (fnSource.includes('.-epub-media-overlay-active')) {
              if (!activeId || section !== 2) return null;
              return {
                id: activeId,
                text: 'There now is your insular city.',
                docText: 'There now is your insular city.',
                classes: ['-epub-media-overlay-active', 'active-item'],
                htmlClasses: ['rendered-with-mo'],
                bg: 'rgb(13, 146, 95)',
                color: 'rgb(241, 241, 220)',
                hasReadAloudAttr: false,
              };
            }
            return null;
          }, 'blob:http://127.0.0.1/mobydick_2.xhtml');

          return createMockPage({
            hasFxl: expectFxl && mode !== 'missing-fxl',
            getFrames: () => (section === 0 ? [intro] : section === 1 ? [doc1] : [doc2]),
            onNextSection: () => {
              section = 1;
            },
            isReadAloudPressed: () => playing,
            onReadAloudToggle: () => {
              playing = true;
              if (section === 2) {
                activeId = 'c01p0002';
                baseTime = 106.5;
                trackCount += 1;
              } else {
                activeId = 'c01w00001';
                baseTime = 29.3;
              }
            },
            onReadAloudStop: () => {
              playing = false;
              activeId = null;
            },
            getMolAudioLatest: () => {
              pollCount += 1;
              return {
                count: trackCount,
                src: `blob:http://127.0.0.1/mobydick_${trackCount}.mp4`,
                readyState: 4,
                duration: 182,
                currentTime: baseTime + pollCount * 0.1,
                paused: false,
                ended: false,
                decodedBytes: 2048,
                error: null,
              };
            },
            onMolAudioSeek: (t) => {
              if (t >= 106.5) {
                if (mode !== 'no-doc2') {
                  section = 2;
                  activeId = 'c01p0002';
                  baseTime = 106.5;
                  if (separateSmil) trackCount += 1;
                }
              } else if (t >= 97.5) {
                activeId = 'c01s0008';
                baseTime = 98.0;
              }
              return true;
            },
          });
        };

        expect((await check.run(createCtx(makePage('pass')))).pass).toBe(true);
        expect((await check.run(createCtx(makePage('no-doc2')))).pass).toBe(false);
        if (expectFxl) {
          expect((await check.run(createCtx(makePage('missing-fxl')))).pass).toBe(false);
        }
      }, 20_000);
    }

    it('mol-navigation passes when TOC click switches playback from ch1 to ch2 and fails if playback stops on navigation', async () => {
      const check = await getCheck('mol-navigation');

      const makePage = (mode: 'pass' | 'stops-on-nav') => {
        let chapter = 1;
        let playing = false;
        let activeId: string | null = null;
        let trackCount = 1;
        let pollCount = 0;

        const makeChapterFrame = (ch: 1 | 2) =>
          createMockFrame((fnSource: string, arg?: unknown) => {
            if (fnSource.includes('document.getElementById(id)')) return arg === 'mo-1';
            if (fnSource.includes('hasSvgPb')) return !playing && activeId === null;
            if (fnSource.includes('.-epub-media-overlay-active')) {
              if (!activeId || chapter !== ch) return null;
              return {
                id: activeId,
                text: `Chapter ${ch}`,
                docText: `Chapter ${ch} content`,
                classes: ['-epub-media-overlay-active', 'my-active-item'],
                htmlClasses: ['my-document-playing'],
                bg: 'rgb(13, 146, 95)',
                color: 'rgb(241, 241, 220)',
                hasReadAloudAttr: false,
              };
            }
            return null;
          }, `blob:http://127.0.0.1/ch${ch}.xhtml`);

        const ch1 = makeChapterFrame(1);
        const ch2 = makeChapterFrame(2);

        return createMockPage({
          getFrames: () => [chapter === 1 ? ch1 : ch2],
          isReadAloudPressed: () => playing,
          onReadAloudToggle: () => {
            playing = true;
            activeId = 'mo-1';
          },
          onReadAloudStop: () => {
            playing = false;
            activeId = null;
          },
          onTocLinkClick: (text) => {
            if (text === 'Chapter 2') {
              chapter = 2;
              if (mode === 'stops-on-nav') {
                playing = false;
                activeId = null;
              } else {
                playing = true;
                activeId = 'mo-1';
                trackCount = 2;
              }
            }
          },
          getMolAudioLatest: () => {
            pollCount += 1;
            return {
              count: trackCount,
              src: `blob:http://127.0.0.1/ch${trackCount}.mp3`,
              readyState: 4,
              duration: 29,
              currentTime: 0.05 + pollCount * 0.1,
              paused: !playing,
              ended: false,
              decodedBytes: 2048,
              error: null,
            };
          },
        });
      };

      expect((await check.run(createCtx(makePage('pass')))).pass).toBe(true);
      expect((await check.run(createCtx(makePage('stops-on-nav')))).pass).toBe(false);
    }, 20_000);
  });

  describe('hardened flow, spine-override, and mixed-layout helpers', () => {
    const VALID_CSP =
      "default-src 'none'; script-src 'none'; img-src blob: data:; style-src blob: 'unsafe-inline'; font-src blob: data:";

    function makeSolidPng(width: number, height: number, r: number, g: number, b: number): Buffer {
      const crcTable = new Uint32Array(256);
      for (let n = 0; n < 256; n += 1) {
        let c = n;
        for (let k = 0; k < 8; k += 1) {
          c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        crcTable[n] = c >>> 0;
      }
      const crc32 = (buf: Buffer) => {
        let c = 0xffffffff;
        for (let i = 0; i < buf.length; i += 1) {
          c = (crcTable[(c ^ (buf[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
        }
        return (c ^ 0xffffffff) >>> 0;
      };
      const makeChunk = (type: string, data: Buffer) => {
        const typeBuf = Buffer.from(type, 'ascii');
        const lenBuf = Buffer.alloc(4);
        lenBuf.writeUInt32BE(data.length, 0);
        const crcBuf = Buffer.alloc(4);
        crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
        return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
      };
      const ihdr = Buffer.alloc(13);
      ihdr.writeUInt32BE(width, 0);
      ihdr.writeUInt32BE(height, 4);
      ihdr[8] = 8;
      ihdr[9] = 6;
      const raw = Buffer.alloc(height * (1 + width * 4));
      for (let y = 0; y < height; y += 1) {
        const row = y * (1 + width * 4);
        raw[row] = 0;
        for (let x = 0; x < width; x += 1) {
          const p = row + 1 + x * 4;
          raw[p] = r;
          raw[p + 1] = g;
          raw[p + 2] = b;
          raw[p + 3] = 255;
        }
      }
      return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        makeChunk('IHDR', ihdr),
        makeChunk('IDAT', deflateSync(raw)),
        makeChunk('IEND', Buffer.alloc(0)),
      ]);
    }

    const PAINTED_PNG = makeSolidPng(30, 30, 20, 80, 200);
    const BLANK_PNG = makeSolidPng(30, 30, 255, 255, 255);

    interface HardenedMockFrameOpts {
      url: string;
      text?: string;
      hasLoadedImg?: boolean;
      innerWidth?: number;
      innerHeight?: number;
      csp?: string;
      imgSrc?: string;
      bodyId?: string;
      getColWidth?: () => string;
      getBodyHeight?: () => number;
      getBox?: () => BoundingBox | null;
      getFirstPBox?: () => BoundingBox | null;
    }

    function makeHardenedFrame(opts: HardenedMockFrameOpts) {
      return {
        url: () => opts.url,
        frameElement: async () => ({
          boundingBox: async () => (opts.getBox ? opts.getBox() : { x: 140, y: 100, width: 1000, height: 600 }),
        }),
        locator: (selector: string) => ({
          first: () => ({
            boundingBox: async () => {
              if (selector === 'p' && opts.getFirstPBox) return opts.getFirstPBox();
              return { x: 180, y: 140, width: 400, height: 60 };
            },
          }),
        }),
        evaluate: async (fn: unknown) => {
          const src = String(fn);
          if (src.includes('document.body?.id ===')) {
            return opts.bodyId === 'p3';
          }
          if (src.includes('hasLoadedImg')) {
            return {
              ready: true,
              text: opts.text ?? '',
              hasLoadedImg: opts.hasLoadedImg ?? false,
            };
          }
          if (src.includes('Content-Security-Policy')) {
            return {
              innerWidth: opts.innerWidth ?? 1000,
              innerHeight: opts.innerHeight ?? 600,
              csp: opts.csp ?? '',
              imgSrc: opts.imgSrc ?? 'blob:http://127.0.0.1/img.png',
            };
          }
          if (src.includes('window.innerWidth') && src.includes('window.innerHeight')) {
            return {
              innerWidth: opts.innerWidth ?? 900,
              innerHeight: opts.innerHeight ?? 600,
            };
          }
          if (src.includes('getBoundingClientRect().height')) {
            return opts.getBodyHeight ? opts.getBodyHeight() : 600;
          }
          if (src.includes('ready:') && src.includes('colWidth:')) {
            return {
              ready: true,
              colWidth: opts.getColWidth ? opts.getColWidth() : '660px',
            };
          }
          if (src.includes('columnWidth')) {
            return opts.getColWidth ? opts.getColWidth() : '660px';
          }
          if (src.includes('document.readyState')) {
            return true;
          }
          if (src.includes('document.body?.textContent')) {
            return opts.text ?? '';
          }
          return null;
        },
      };
    }

    interface HardenedMockPageOpts {
      getEngineTag: () => 'foliate-fxl' | 'foliate-paginator';
      getFlow?: () => string | null;
      getLayoutSelect?: () => 'paginated' | 'scrolled' | null;
      getFrames: () => Array<ReturnType<typeof makeHardenedFrame>>;
      getSectionIndicator?: () => string;
      getViewportBox?: () => BoundingBox | null;
      onNextSection?: () => void;
      onKeyPress?: (key: string) => void;
      onSetViewportSize?: (size: { width: number; height: number }) => void;
      onScreenshot?: () => Buffer;
      onToggleSpread?: (side: 'left' | 'right') => boolean;
      onWaitForTimeout?: (ms: number) => void;
    }

    function makeHardenedPage(opts: HardenedMockPageOpts) {
      let currentViewport = { width: 1280, height: 800 };
      const viewportHistory: Array<{ width: number; height: number }> = [];
      return {
        viewportHistory,
        waitForTimeout: async (ms: number) => {
          opts.onWaitForTimeout?.(ms);
        },
        locator: (selector: string) => ({
          isVisible: async () => selector === '#reader-view',
          textContent: async () => (selector === '#section-indicator' ? (opts.getSectionIndicator?.() ?? '') : ''),
          boundingBox: async () => {
            if (selector === '#reader-viewport') {
              return opts.getViewportBox ? opts.getViewportBox() : { x: 0, y: 0, width: 1280, height: 800 };
            }
            return null;
          },
          focus: async () => undefined,
          click: async () => {
            if (selector === '#next-section') opts.onNextSection?.();
          },
        }),
        keyboard: {
          press: async (key: string) => {
            opts.onKeyPress?.(key);
          },
        },
        frames: () => opts.getFrames(),
        evaluate: async (fn: unknown, arg?: unknown) => {
          const src = String(fn);
          if (src.includes('layoutSelectValue')) {
            const tag = opts.getEngineTag();
            const flow = opts.getFlow ? opts.getFlow() : 'paginated';
            const layoutSelectValue = opts.getLayoutSelect ? opts.getLayoutSelect() : flow;
            return {
              hasPaginator: tag === 'foliate-paginator',
              flow: tag === 'foliate-paginator' ? flow : null,
              hasRoll: false,
              layoutSelectValue,
            };
          }
          if (src.includes('aria-disabled')) {
            return true;
          }
          if (src.includes("sec.pageSpread = 'right'")) {
            return opts.onToggleSpread ? opts.onToggleSpread('right') : false;
          }
          if (src.includes("sec.pageSpread = 'left'")) {
            opts.onToggleSpread?.('left');
            return true;
          }
          if (src.includes('querySelector(expected)') && arg && typeof arg === 'object') {
            const { expected } = arg as { expected: string };
            const active = opts.getEngineTag();
            if (active !== expected) return null;
            return {
              tag: active,
              flow: opts.getFlow ? opts.getFlow() : 'paginated',
            };
          }
          return null;
        },
        screenshot: async () => (opts.onScreenshot ? opts.onScreenshot() : PAINTED_PNG),
        viewportSize: () => currentViewport,
        setViewportSize: async (size: { width: number; height: number }) => {
          currentViewport = size;
          viewportHistory.push(size);
          opts.onSetViewportSize?.(size);
        },
      };
    }

    it('checkPkgFlowPaginated (lay-pkg-flow-paginated) passes when PageDown advances and shifts horizontally, waits past post-turn cooldown, and fails if PageDown stalls', async () => {
      const check = await getCheck('lay-pkg-flow-paginated');

      const buildPage = (mode: 'pass' | 'drop-once' | 'stalls') => {
        let section = 1;
        let chapter2X = 283;
        let chapter2Presses = 0;
        const waitedMs: number[] = [];
        const f1 = makeHardenedFrame({
          url: 'blob:http://127.0.0.1/content_001.xhtml',
          text: 'Paginated Flow',
          getColWidth: () => '660px',
          getBox: () => ({ x: 283, y: 138, width: 714, height: 552 }),
        });
        const f2 = makeHardenedFrame({
          url: 'blob:http://127.0.0.1/content_002.xhtml',
          text: 'Chapter 1. Loomings.',
          getColWidth: () => '660px',
          getBox: () => ({ x: chapter2X, y: 138, width: 4999, height: 552 }),
        });
        const page = makeHardenedPage({
          getEngineTag: () => 'foliate-paginator',
          getFlow: () => 'paginated',
          getLayoutSelect: () => 'paginated',
          getSectionIndicator: () => `Section ${section} of 4`,
          getFrames: () => [section === 1 ? f1 : f2],
          onWaitForTimeout: (ms) => {
            waitedMs.push(ms);
          },
          onKeyPress: (key) => {
            if (key !== 'PageDown' || mode === 'stalls') return;
            if (section === 1) {
              section = 2;
              return;
            }
            chapter2Presses += 1;
            if (mode === 'drop-once' && chapter2Presses === 1) return;
            chapter2X -= 715;
          },
        });
        return { page, waitedMs };
      };

      const passRun = buildPage('pass');
      expect((await check.run({ page: passRun.page })).pass).toBe(true);
      expect(passRun.waitedMs.some((ms) => ms >= 100)).toBe(true);

      const dropOnceRun = buildPage('drop-once');
      expect((await check.run({ page: dropOnceRun.page })).pass).toBe(true);

      const stallRun = buildPage('stalls');
      expect((await check.run({ page: stallRun.page })).pass).toBe(false);
    }, 15_000);

    it('checkPkgFlowScrolledDoc (lay-pkg-flow-scrolled-doc) passes on #next-section + PageDown vertical scroll (> 20px) and fails if scroll stalls', async () => {
      const check = await getCheck('lay-pkg-flow-scrolled-doc');

      const buildPage = (mode: 'pass' | 'no-nav' | 'no-scroll') => {
        let section = 1;
        let section2Y = 100;
        const f1 = makeHardenedFrame({
          url: 'blob:http://127.0.0.1/content_001.xhtml',
          text: 'Scrolled Flow',
          getColWidth: () => 'auto',
          getBox: () => ({ x: 100, y: 100, width: 900, height: 400 }),
        });
        const f2 = makeHardenedFrame({
          url: 'blob:http://127.0.0.1/content_002.xhtml',
          text: 'Chapter 1. Loomings.',
          getColWidth: () => 'auto',
          getBox: () => ({ x: 100, y: section2Y, width: 900, height: 3000 }),
        });
        return makeHardenedPage({
          getEngineTag: () => 'foliate-paginator',
          getFlow: () => 'scrolled',
          getLayoutSelect: () => 'scrolled',
          getFrames: () => [section === 1 ? f1 : f2],
          onNextSection: () => {
            if (mode !== 'no-nav') section = 2;
          },
          onKeyPress: (key) => {
            if (key === 'PageDown' && section === 2 && mode === 'pass') {
              section2Y -= 150;
            }
          },
        });
      };

      expect((await check.run({ page: buildPage('pass') })).pass).toBe(true);
      expect((await check.run({ page: buildPage('no-nav') })).pass).toBe(false);
      expect((await check.run({ page: buildPage('no-scroll') })).pass).toBe(false);
    }, 15_000);

    it('checkSpineOverridePrePagToReflow (lay-pp-spine-overrides_image-spine-pp) verifies ICB, pixels, STRICT_EPUB_CSP, and Page 2 reflow resize', async () => {
      const check = await getCheck('lay-pp-spine-overrides_image-spine-pp');

      const buildPage = (mode: 'pass' | 'no-csp' | 'blank' | 'no-reflow') => {
        let step = 1;
        let viewportWidth = 1280;
        const p1 = makeHardenedFrame({
          url: 'blob:http://127.0.0.1/page_001.xhtml',
          text: '',
          hasLoadedImg: true,
          innerWidth: 1000,
          innerHeight: 600,
          csp: mode === 'no-csp' ? '' : VALID_CSP,
        });
        const p2 = makeHardenedFrame({
          url: 'blob:http://127.0.0.1/page_002.xhtml',
          text: 'Lorem ipsum reflowable section',
          getBodyHeight: () => (mode === 'no-reflow' ? 500 : viewportWidth <= 600 ? 740 : 500),
        });
        return makeHardenedPage({
          getEngineTag: () => (step === 1 ? 'foliate-fxl' : 'foliate-paginator'),
          getFrames: () => [step === 1 ? p1 : p2],
          onNextSection: () => {
            step = 2;
          },
          onSetViewportSize: (size) => {
            viewportWidth = size.width;
          },
          onScreenshot: () => (mode === 'blank' ? BLANK_PNG : PAINTED_PNG),
        });
      };

      const passPage = buildPage('pass');
      expect((await check.run({ page: passPage })).pass).toBe(true);
      expect(passPage.viewportSize()).toEqual({ width: 1280, height: 800 });

      expect((await check.run({ page: buildPage('no-csp') })).pass).toBe(false);
      expect((await check.run({ page: buildPage('blank') })).pass).toBe(false);

      const noReflowPage = buildPage('no-reflow');
      expect((await check.run({ page: noReflowPage })).pass).toBe(false);
      expect(noReflowPage.viewportSize()).toEqual({ width: 1280, height: 800 });
    }, 20_000);

    it('checkSpineOverrideReflowToPrePag (lay-pp-spine-overrides_image-spine-reflow) fails on null viewportBox, missing CSP, or missing reflow', async () => {
      const check = await getCheck('lay-pp-spine-overrides_image-spine-reflow');

      const buildPage = (mode: 'pass' | 'null-viewport' | 'no-csp' | 'no-reflow') => {
        let step = 1;
        let viewportWidth = 1280;
        const p1 = makeHardenedFrame({
          url: 'blob:http://127.0.0.1/page_001.xhtml',
          text: 'Lorem ipsum page 1',
        });
        const p2 = makeHardenedFrame({
          url: 'blob:http://127.0.0.1/page_002.xhtml',
          text: '',
          hasLoadedImg: true,
          innerWidth: 1000,
          innerHeight: 600,
          csp: mode === 'no-csp' ? '' : VALID_CSP,
          getBox: () => ({ x: 140, y: 100, width: 1000, height: 600 }),
        });
        const p3 = makeHardenedFrame({
          url: 'blob:http://127.0.0.1/page_003.xhtml',
          text: 'Lorem ipsum Third Section',
          getBodyHeight: () => (mode === 'no-reflow' ? 1200 : viewportWidth <= 600 ? 1800 : 1200),
        });
        return makeHardenedPage({
          getEngineTag: () => (step === 2 ? 'foliate-fxl' : 'foliate-paginator'),
          getFrames: () => [step === 1 ? p1 : step === 2 ? p2 : p3],
          getViewportBox: () => (mode === 'null-viewport' ? null : { x: 0, y: 0, width: 1280, height: 800 }),
          onNextSection: () => {
            step += 1;
          },
          onSetViewportSize: (size) => {
            viewportWidth = size.width;
          },
          onScreenshot: () => PAINTED_PNG,
        });
      };

      expect((await check.run({ page: buildPage('pass') })).pass).toBe(true);
      expect((await check.run({ page: buildPage('null-viewport') })).pass).toBe(false);
      expect((await check.run({ page: buildPage('no-csp') })).pass).toBe(false);
      expect((await check.run({ page: buildPage('no-reflow') })).pass).toBe(false);
    }, 20_000);

    it('checkLayPageLayoutBoth (lay-page-layout-both) verifies 900x600 FXL ICB and Page 2 resize reflow', async () => {
      const check = await getCheck('lay-page-layout-both');

      const buildPage = (mode: 'pass' | 'no-reflow' | 'bad-icb') => {
        let step = 1;
        let viewportWidth = 1280;
        const p1 = makeHardenedFrame({
          url: 'blob:http://127.0.0.1/page_001.xhtml',
          text: 'Page 1.',
          innerWidth: mode === 'bad-icb' ? 800 : 900,
          innerHeight: 600,
        });
        const p2 = makeHardenedFrame({
          url: 'blob:http://127.0.0.1/page_002.xhtml',
          text: 'Page 2. Reflowable.',
          getBodyHeight: () => (mode === 'no-reflow' ? 550 : viewportWidth <= 600 ? 740 : 550),
        });
        const p3 = makeHardenedFrame({
          url: 'blob:http://127.0.0.1/page_003.xhtml',
          text: 'Page 3.',
          innerWidth: 900,
          innerHeight: 600,
        });
        return makeHardenedPage({
          getEngineTag: () => (step === 2 ? 'foliate-paginator' : 'foliate-fxl'),
          getFrames: () => [step === 1 ? p1 : step === 2 ? p2 : p3],
          onNextSection: () => {
            step += 1;
          },
          onSetViewportSize: (size) => {
            viewportWidth = size.width;
          },
        });
      };

      expect((await check.run({ page: buildPage('pass') })).pass).toBe(true);
      expect((await check.run({ page: buildPage('bad-icb') })).pass).toBe(false);
      expect((await check.run({ page: buildPage('no-reflow') })).pass).toBe(false);
    }, 20_000);

    it('checkLayPageLayoutBothSpread (lay-page-layout-both-spread) fails on null viewportBox or broken page-spread-right placement', async () => {
      const check = await getCheck('lay-page-layout-both-spread');

      const buildPage = (mode: 'pass' | 'null-viewport' | 'no-right-shift') => {
        let step = 1;
        let spreadSide: 'left' | 'right' = 'left';
        const p1 = makeHardenedFrame({ url: 'blob:http://127.0.0.1/p1', text: 'Page 1.', innerWidth: 900, innerHeight: 600 });
        const p2 = makeHardenedFrame({
          url: 'blob:http://127.0.0.1/p2',
          text: 'Page 2.',
          getFirstPBox: () =>
            spreadSide === 'right' && mode !== 'no-right-shift'
              ? { x: 680, y: 120, width: 320, height: 60 }
              : { x: 180, y: 120, width: 320, height: 60 },
        });
        const p3 = makeHardenedFrame({ url: 'blob:http://127.0.0.1/p3', text: 'Page 3.', innerWidth: 900, innerHeight: 600 });
        const p4 = makeHardenedFrame({ url: 'blob:http://127.0.0.1/p4', text: 'Page 4.' });
        const p5 = makeHardenedFrame({
          url: 'blob:http://127.0.0.1/p5',
          text: 'Page 5.',
          innerWidth: 900,
          innerHeight: 600,
          getBox: () => ({ x: 40, y: 100, width: 500, height: 600 }),
        });
        const frames = [p1, p2, p3, p4, p5];
        return makeHardenedPage({
          getEngineTag: () => (step === 2 || step === 4 ? 'foliate-paginator' : 'foliate-fxl'),
          getFlow: () => 'paginated',
          getFrames: () => [frames[Math.min(step - 1, frames.length - 1)]!],
          getViewportBox: () => (mode === 'null-viewport' ? null : { x: 0, y: 0, width: 1280, height: 800 }),
          onNextSection: () => {
            step += 1;
          },
          onToggleSpread: (side) => {
            spreadSide = side;
            return true;
          },
        });
      };

      expect((await check.run({ page: buildPage('pass') })).pass).toBe(true);
      expect((await check.run({ page: buildPage('null-viewport') })).pass).toBe(false);
      expect((await check.run({ page: buildPage('no-right-shift') })).pass).toBe(false);
    }, 20_000);

    it('checkLayRenditionFlowPrePag (lay-rendition-flow-pre-pag) verifies scrolled reflow resize and 900x600 FXL pages', async () => {
      const check = await getCheck('lay-rendition-flow-pre-pag');

      const buildPage = (mode: 'pass' | 'no-reflow' | 'bad-icb') => {
        let step = 1;
        let viewportWidth = 1280;
        const c1 = makeHardenedFrame({
          url: 'blob:http://127.0.0.1/c1',
          text: 'Content 1 scrolled',
          getBodyHeight: () => (mode === 'no-reflow' ? 1800 : viewportWidth <= 600 ? 2300 : 1800),
        });
        const c2 = makeHardenedFrame({
          url: 'blob:http://127.0.0.1/c2',
          text: 'own viewport',
          innerWidth: mode === 'bad-icb' ? 500 : 900,
          innerHeight: 600,
        });
        const c3 = makeHardenedFrame({
          url: 'blob:http://127.0.0.1/c3',
          text: 'Page 3',
          bodyId: 'p3',
          innerWidth: 900,
          innerHeight: 600,
        });
        const c4 = makeHardenedFrame({
          url: 'blob:http://127.0.0.1/c4',
          text: 'End of test.',
        });
        const frames = [c1, c2, c3, c4];
        return makeHardenedPage({
          getEngineTag: () => (step === 2 || step === 3 ? 'foliate-fxl' : 'foliate-paginator'),
          getFlow: () => 'scrolled',
          getFrames: () => [frames[Math.min(step - 1, frames.length - 1)]!],
          onNextSection: () => {
            step += 1;
          },
          onSetViewportSize: (size) => {
            viewportWidth = size.width;
          },
        });
      };

      expect((await check.run({ page: buildPage('pass') })).pass).toBe(true);
      expect((await check.run({ page: buildPage('no-reflow') })).pass).toBe(false);
      expect((await check.run({ page: buildPage('bad-icb') })).pass).toBe(false);
    }, 20_000);
  });
});
