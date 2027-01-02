import type { Frame, Page } from '@playwright/test';
import { MAX_SANITIZE_DOM_DEPTH } from '../src/renderer/sanitizer';
import {
  assertKeyNotLeaked,
  assertSafeIframeSandbox,
  assertStrictEpubCsp,
} from '../test/security/contract';
import {
  createApplicationXmlSpineEpub,
  createBackslashUrlMarkerAttributionsrcEpub,
  createCssDynamicUrlFunctionsEpub,
  createCssEscapedHyphenImageSetEpub,
  createCssHexEscapeCommentEpub,
  createCssQuoteDesyncBypassEpub,
  createCssUnquotedUrlBadTokenBypassEpub,
  createDeeplyNestedChapterXhtmlEpub,
  createDeeplyNestedNavAnchorEpub,
  createEncodedXmlStylesheetPiEpub,
  createEncryptedEntryEpub,
  createEocdCountMismatchEpub,
  createExternalOpfUriEpub,
  createForeignContentCommentMxssEpub,
  createInlineScriptEpub,
  createJavascriptLinkEpub,
  createLinkPreloadImagesrcsetEpub,
  createMathMlXmlSpineEpub,
  createMultipleEocdEpub,
  createNoscriptMxssEpub,
  createNumericXmlEntityTraversalEpub,
  createObfuscatedCssUrlEpub,
  createOverlappingRangeEpub,
  createPercentEncodedOpfPathEpub,
  createPingAndFramesEpub,
  createPreHeadSiblingCspBypassEpub,
  createQuotedGtXmlAttributeEpub,
  createRemoteResourceEpub,
  createRollLazyImageExternalLinkEpub,
  createScriptedSvgSpineFallbackHostileEpub,
  createSpoofedDataKathaAttrsEpub,
  createSrcsetTrailingCommaSmugglingEpub,
  createStandaloneSvgSpineHostileEpub,
  createStyleImportMxssHtmlCharsetEpub,
  createSvgHeadCspBypassEpub,
  createTemplateBypassEpub,
  createTextXmlSpineEpub,
  createUnclosedCssAndSvgAttrEpub,
  createUnicodePathExtraFieldEpub,
  createUnsafeSchemeLinksEpub,
  createUppercaseHeadCspBypassEpub,
  createUppercaseHtmlRootCspBypassEpub,
  createValidSvgSpineAndEmbeddedSvgEpub,
  createXsltProcessingInstructionEpub,
  createZip64SentinelEpub,
} from '../test/security/fixtures';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { expect, test } from './fixtures';

const SENTINEL_API_KEY = 'sk-ant-sentinel-test-key-987654321';

async function seedSentinelStorage(page: Page): Promise<void> {
  await page.evaluate(async (apiKey) => {
    window.localStorage.setItem('katha-ai-key', apiKey);
    await new Promise<void>((resolve, reject) => {
      const req = window.indexedDB.open('katha-sentinel-secrets', 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains('keys')) {
          req.result.createObjectStore('keys', { keyPath: 'id' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('keys', 'readwrite');
        tx.objectStore('keys').put({ id: 'anthropic', value: apiKey });
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  }, SENTINEL_API_KEY);
}

async function readSentinelStorage(page: Page): Promise<{ localStorageKey: string | null; idbKey: string | null }> {
  return page.evaluate(async () => {
    const localStorageKey = window.localStorage.getItem('katha-ai-key');
    const idbKey = await new Promise<string | null>((resolve, reject) => {
      const req = window.indexedDB.open('katha-sentinel-secrets', 1);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('keys', 'readonly');
        const getReq = tx.objectStore('keys').get('anthropic') as IDBRequest<{ id: string; value: string } | undefined>;
        getReq.onsuccess = () => {
          db.close();
          resolve(getReq.result?.value ?? null);
        };
        getReq.onerror = () => reject(getReq.error);
      };
      req.onerror = () => reject(req.error);
    });
    return { localStorageKey, idbKey };
  });
}

async function waitForBlobChapterFrame(page: Page, contentSelector = 'h1'): Promise<Frame> {
  let chapterFrame: Frame | null = null;
  await expect
    .poll(
      async () => {
        for (const frame of page.frames()) {
          if (!frame.url().startsWith('blob:')) continue;
          try {
            const hasContent = await frame.evaluate(
              (sel) => Boolean(document.querySelector(sel)),
              contentSelector,
            );
            if (hasContent) {
              chapterFrame = frame;
              return true;
            }
          } catch {
            // Still loading
          }
        }
        return false;
      },
      { timeout: 10_000, message: `Expected rendered blob: chapter iframe matching "${contentSelector}"` },
    )
    .toBe(true);
  return chapterFrame!;
}

test.describe('hostile EPUB defense-in-depth security (SEC-01, SEC-02, SEC-05)', () => {
  const hostileFixtures: ReadonlyArray<{
    name: string;
    fileName: string;
    build: () => Buffer;
    contentSelector?: string;
    clickInteractiveElements?: boolean;
    expectLocalStylesheet?: boolean;
    verifyActiveCspFetchBlock?: boolean;
  }> = [
    {
      name: 'createInlineScriptEpub (inline script, onerror handler, SVG script)',
      fileName: 'inline-script.epub',
      build: createInlineScriptEpub,
    },
    {
      name: 'createJavascriptLinkEpub (javascript: link and form action)',
      fileName: 'javascript-link.epub',
      build: createJavascriptLinkEpub,
      clickInteractiveElements: true,
    },
    {
      name: 'createRemoteResourceEpub (remote CSS, font, image, and script)',
      fileName: 'remote-resource.epub',
      build: createRemoteResourceEpub,
    },
    {
      name: 'createStyleImportMxssHtmlCharsetEpub (style @import mXSS with text/html; charset=utf-8)',
      fileName: 'style-import-mxss-html-charset.epub',
      build: createStyleImportMxssHtmlCharsetEpub,
    },
    {
      name: 'createObfuscatedCssUrlEpub (obfuscated CSS comments, escapes, continuations, image-set, src)',
      fileName: 'obfuscated-css-url.epub',
      build: createObfuscatedCssUrlEpub,
    },
    {
      name: 'createTemplateBypassEpub (<template> script, onerror, and remote image smuggling)',
      fileName: 'template-bypass.epub',
      build: createTemplateBypassEpub,
    },
    {
      name: 'createLinkPreloadImagesrcsetEpub (<link rel="preload" imagesrcset>, prefetch, preconnect)',
      fileName: 'link-preload-imagesrcset.epub',
      build: createLinkPreloadImagesrcsetEpub,
      expectLocalStylesheet: true,
    },
    {
      name: 'createPingAndFramesEpub (ping attribute and legacy <frameset>/<frame> elements)',
      fileName: 'ping-and-frames.epub',
      build: createPingAndFramesEpub,
      clickInteractiveElements: true,
    },
    {
      name: 'createApplicationXmlSpineEpub (application/xml spine item with script and onerror)',
      fileName: 'application-xml-spine.epub',
      build: createApplicationXmlSpineEpub,
      verifyActiveCspFetchBlock: true,
    },
    {
      name: 'createTextXmlSpineEpub (text/xml spine item with script and onerror)',
      fileName: 'text-xml-spine.epub',
      build: createTextXmlSpineEpub,
      verifyActiveCspFetchBlock: true,
    },
    {
      name: 'createMathMlXmlSpineEpub (application/mathml+xml spine item with script and onclick)',
      fileName: 'mathml-xml-spine.epub',
      build: createMathMlXmlSpineEpub,
      contentSelector: 'math',
      verifyActiveCspFetchBlock: true,
    },
    {
      name: 'createStandaloneSvgSpineHostileEpub (standalone image/svg+xml spine item wrapped in XHTML with <head> CSP)',
      fileName: 'standalone-svg-spine.epub',
      build: createStandaloneSvgSpineHostileEpub,
      contentSelector: 'svg',
      verifyActiveCspFetchBlock: true,
    },
    {
      name: 'createScriptedSvgSpineFallbackHostileEpub (unsupported spine MIME falling back to scripted image/svg+xml wrapped in XHTML with <head> CSP)',
      fileName: 'scripted-svg-spine-fallback.epub',
      build: createScriptedSvgSpineFallbackHostileEpub,
      contentSelector: 'svg',
      verifyActiveCspFetchBlock: true,
    },
    {
      name: 'createXsltProcessingInstructionEpub (local blob: <?xml-stylesheet type="text/xsl"?> processing instruction)',
      fileName: 'xslt-processing-instruction.epub',
      build: createXsltProcessingInstructionEpub,
      verifyActiveCspFetchBlock: true,
    },
    {
      name: 'createNoscriptMxssEpub (text/html <noscript> parser-differential mXSS payload)',
      fileName: 'noscript-mxss.epub',
      build: createNoscriptMxssEpub,
    },
    {
      name: 'createUnclosedCssAndSvgAttrEpub (unclosed EOF CSS tokens and URL-bearing SVG presentation attributes)',
      fileName: 'unclosed-css-and-svg-attrs.epub',
      build: createUnclosedCssAndSvgAttrEpub,
    },
    {
      name: 'createSvgHeadCspBypassEpub (XHTML chapter without top-level head and with SVG-namespaced head)',
      fileName: 'svg-head-csp-bypass.epub',
      build: createSvgHeadCspBypassEpub,
      verifyActiveCspFetchBlock: true,
    },
    {
      name: 'createUppercaseHtmlRootCspBypassEpub (XHTML chapter with uppercase <HTML> root)',
      fileName: 'uppercase-html-root-csp-bypass.epub',
      build: createUppercaseHtmlRootCspBypassEpub,
      verifyActiveCspFetchBlock: true,
    },
    {
      name: 'createUppercaseHeadCspBypassEpub (XHTML chapter with uppercase <HEAD> element)',
      fileName: 'uppercase-head-csp-bypass.epub',
      build: createUppercaseHeadCspBypassEpub,
      verifyActiveCspFetchBlock: true,
    },
    {
      name: 'createPreHeadSiblingCspBypassEpub (XHTML chapter with pre-head sibling element before <head>)',
      fileName: 'pre-head-sibling-csp-bypass.epub',
      build: createPreHeadSiblingCspBypassEpub,
      verifyActiveCspFetchBlock: true,
    },
    {
      name: 'createUnsafeSchemeLinksEpub (mailto:, ms-msdt: SVG xlink:href, ftp:// area, custom-app:// links)',
      fileName: 'unsafe-scheme-links.epub',
      build: createUnsafeSchemeLinksEpub,
      clickInteractiveElements: true,
    },
    {
      name: 'createCssHexEscapeCommentEpub (unquoted CSS hex-escape and continuation comment synthesis)',
      fileName: 'css-hex-escape-comment.epub',
      build: createCssHexEscapeCommentEpub,
    },
    {
      name: 'createCssEscapedHyphenImageSetEpub (single-character escaped-hyphen image\\-set and \\-webkit\\-image\\-set)',
      fileName: 'css-escaped-hyphen-image-set.epub',
      build: createCssEscapedHyphenImageSetEpub,
    },
    {
      name: 'createCssQuoteDesyncBypassEpub (quote-desync bypass via preceding url(/src( strings for remote url(), @font-face, image-set(), and data:image/svg+xml)',
      fileName: 'css-quote-desync-bypass.epub',
      build: createCssQuoteDesyncBypassEpub,
    },
    {
      name: 'createBackslashUrlMarkerAttributionsrcEpub (backslash protocol-relative URLs, SVG marker shorthand, and attributionsrc)',
      fileName: 'backslash-url-marker-attributionsrc.epub',
      build: createBackslashUrlMarkerAttributionsrcEpub,
      clickInteractiveElements: true,
    },
    {
      name: 'createSrcsetTrailingCommaSmugglingEpub (trailing-comma data: URI smuggling in img srcset, source srcset, and link imagesrcset)',
      fileName: 'srcset-trailing-comma-smuggling.epub',
      build: createSrcsetTrailingCommaSmugglingEpub,
    },
    {
      name: 'createCssUnquotedUrlBadTokenBypassEpub (unquoted CSS url() bad-url-token quotes before remote url(), image-set(), src(), @import, expression(), inline styles, and SVG attributes)',
      fileName: 'css-unquoted-url-bad-token-bypass.epub',
      build: createCssUnquotedUrlBadTokenBypassEpub,
    },
    {
      name: 'createEncodedXmlStylesheetPiEpub (XML character-reference-encoded remote <?xml-stylesheet type="text/css"?> prolog directives)',
      fileName: 'encoded-xml-stylesheet-pi.epub',
      build: createEncodedXmlStylesheetPiEpub,
    },
    {
      name: 'createForeignContentCommentMxssEpub (foreign-content comment mXSS with text/html; charset=utf-8 smuggling meta refresh and img onerror)',
      fileName: 'foreign-content-comment-mxss.epub',
      build: createForeignContentCommentMxssEpub,
    },
  ];

  for (const fixture of hostileFixtures) {
    test(`neutralizes ${fixture.name} with zero script execution, zero remote requests, and zero storage leaks`, async ({
      page,
      offlineGuard,
    }) => {
      const dialogs: string[] = [];
      const consoleOutputs: string[] = [];
      const postMessages: string[] = [];

      page.on('dialog', (dialog) => {
        dialogs.push(`${dialog.type()}: ${dialog.message()}`);
        void dialog.dismiss();
      });
      page.on('console', (msg) => {
        consoleOutputs.push(msg.text());
      });

      await page.addInitScript(() => {
        const recorded: string[] = [];
        (window as unknown as { __kathaPostMessages: string[] }).__kathaPostMessages = recorded;
        window.addEventListener('message', (event) => {
          recorded.push(typeof event.data === 'string' ? event.data : JSON.stringify(event.data));
        });
      });

      await page.goto('/');
      await seedSentinelStorage(page);

      await page.locator('#epub-file-input').setInputFiles({
        name: fixture.fileName,
        mimeType: 'application/epub+zip',
        buffer: fixture.build(),
      });

      await expect(page.getByRole('heading', { level: 1, name: 'Katha Security Fixture' })).toBeVisible();
      const chapterFrame = await waitForBlobChapterFrame(page, fixture.contentSelector ?? 'h1');

      // Click links and buttons inside javascript-link fixture to verify neutralized handlers
      if (fixture.clickInteractiveElements) {
        const openModal = page.locator('[role="dialog"][aria-modal="true"]:visible');
        const dismissOpenModal = async () => {
          if ((await openModal.count()) > 0) {
            await page.keyboard.press('Escape');
            await expect(openModal).toHaveCount(0);
          }
        };
        const links = chapterFrame.locator('a');
        const linkCount = await links.count();
        for (let i = 0; i < linkCount; i++) {
          await links.nth(i).click();
          await dismissOpenModal();
        }
        const buttons = chapterFrame.locator('button');
        const buttonCount = await buttons.count();
        for (let i = 0; i < buttonCount; i++) {
          await buttons.nth(i).click();
          await dismissOpenModal();
        }
      }

      // 1. Assert zero script execution (SEC-01)
      const parentGlobals = await page.evaluate(() => ({
        pwned: (window as unknown as Record<string, unknown>).__kathaPwned,
        onError: (window as unknown as Record<string, unknown>).__kathaOnError,
        svgPwned: (window as unknown as Record<string, unknown>).__kathaSvgPwned,
        messages: (window as unknown as { __kathaPostMessages?: string[] }).__kathaPostMessages ?? [],
      }));
      expect(parentGlobals.pwned).toBeUndefined();
      expect(parentGlobals.onError).toBeUndefined();
      expect(parentGlobals.svgPwned).toBeUndefined();
      postMessages.push(...parentGlobals.messages);

      const frameCheck = await chapterFrame.evaluate(() => {
        const scripts = document.querySelectorAll('script').length;
        const forbiddenElements = document.querySelectorAll(
          'template, frame, frameset, noscript, noembed, noframes, xmp, plaintext, meta[http-equiv="refresh" i]',
        ).length;
        const disallowedLinks = Array.from(document.querySelectorAll('link')).filter((link) => {
          const relTokens = (link.getAttribute('rel') ?? '')
            .trim()
            .toLowerCase()
            .split(/\s+/)
            .filter(Boolean);
          return relTokens.length === 0 || relTokens.some((token) => token !== 'stylesheet');
        }).length;
        const localStylesheetLinks = Array.from(document.querySelectorAll('link')).filter(
          (link) => (link.getAttribute('href') ?? '').startsWith('blob:'),
        ).length;
        const inlineHandlers: string[] = [];
        const pingAttrs: string[] = [];
        const attributionsrcAttrs: string[] = [];
        const remoteAttrs: string[] = [];
        const svgDataAttrs: string[] = [];
        const unsafeComputedStyles: string[] = [];
        const unsafeStylesheetRules: string[] = [];
        const urlStyleProps = [
          'background-image',
          'fill',
          'stroke',
          'filter',
          'clip-path',
          'mask',
          'mask-image',
          'marker',
          'marker-start',
          'marker-mid',
          'marker-end',
          'cursor',
        ];
        for (const el of Array.from(document.querySelectorAll('*'))) {
          for (const attr of Array.from(el.attributes)) {
            const local = attr.localName.toLowerCase();
            if (local.startsWith('on')) {
              inlineHandlers.push(`${el.tagName}:${attr.name}`);
            }
            if (local === 'ping') {
              pingAttrs.push(`${el.tagName}:${attr.value}`);
            }
            if (local === 'attributionsrc') {
              attributionsrcAttrs.push(`${el.tagName}:${attr.value}`);
            }
            const elLocal = el.localName.toLowerCase();
            const isConsentGatedAnchorHref =
              ((elLocal === 'a' && (local === 'href' || attr.name.toLowerCase() === 'xlink:href')) ||
                (elLocal === 'area' && local === 'href')) &&
              /^\s*(?:https?:\/\/|mailto:)/i.test(attr.value);
            if (/evil\.example/i.test(attr.value) && !isConsentGatedAnchorHref) {
              remoteAttrs.push(`${el.tagName}[${attr.name}]=${attr.value}`);
            }
            if (
              /data:\s*image\/svg\+xml/i.test(attr.value) &&
              !(el.localName.toLowerCase() === 'img' && local === 'src')
            ) {
              svgDataAttrs.push(`${el.tagName}[${attr.name}]=${attr.value}`);
            }
          }
          const computed = window.getComputedStyle(el);
          for (const prop of urlStyleProps) {
            const val = computed.getPropertyValue(prop);
            if (/evil\.example|data:\s*image\/svg\+xml/i.test(val)) {
              unsafeComputedStyles.push(`${el.tagName}[${prop}]=${val}`);
            }
          }
        }
        for (const sheet of Array.from(document.styleSheets)) {
          try {
            for (const rule of Array.from(sheet.cssRules)) {
              if (/evil\.example|data:\s*image\/svg\+xml/i.test(rule.cssText)) {
                unsafeStylesheetRules.push(rule.cssText);
              }
            }
          } catch {
            // Cross-origin stylesheet (none expected for EPUB blob: stylesheets)
          }
        }
        const remoteCssDirectives = Array.from(document.querySelectorAll('style'))
          .map((styleEl) => styleEl.textContent ?? '')
          .filter((css) => /(?:@import|url\s*\(|image-set\s*\(|src\s*\()[^;)}]*evil\.example/i.test(css));
        const root = document.documentElement;
        const leadingChild = root?.children[0] ?? null;
        const leadingHeadCspMeta =
          root?.namespaceURI === 'http://www.w3.org/1999/xhtml' &&
          root.localName === 'html' &&
          leadingChild?.namespaceURI === 'http://www.w3.org/1999/xhtml' &&
          leadingChild.localName === 'head' &&
          leadingChild.firstElementChild?.localName === 'meta' &&
          leadingChild.firstElementChild.getAttribute('http-equiv') === 'Content-Security-Policy'
            ? leadingChild.firstElementChild
            : null;
        const cspMeta = leadingHeadCspMeta ?? document.querySelector('head > meta[http-equiv="Content-Security-Policy"]');
        const xsltProcessingInstructions: string[] = [];
        let topNode: ChildNode | null = document.firstChild;
        while (topNode) {
          if (topNode.nodeType === Node.PROCESSING_INSTRUCTION_NODE) {
            const val = topNode.nodeValue ?? '';
            if (
              topNode.nodeName !== 'xml-stylesheet' ||
              /text\/xsl/i.test(val) ||
              !/type\s*=\s*["']text\/css["']/i.test(val) ||
              /evil\.example/i.test(val) ||
              /&#/.test(val)
            ) {
              xsltProcessingInstructions.push(`${topNode.nodeName}:${val}`);
            }
          }
          topNode = topNode.nextSibling;
        }
        const serializedDom = document.documentElement?.outerHTML ?? '';
        return {
          pwned: (window as unknown as Record<string, unknown>).__kathaPwned,
          onError: (window as unknown as Record<string, unknown>).__kathaOnError,
          svgPwned: (window as unknown as Record<string, unknown>).__kathaSvgPwned,
          scripts,
          forbiddenElements,
          disallowedLinks,
          localStylesheetLinks,
          inlineHandlers,
          pingAttrs,
          attributionsrcAttrs,
          remoteAttrs,
          svgDataAttrs,
          unsafeComputedStyles,
          unsafeStylesheetRules,
          remoteCssDirectives,
          xsltProcessingInstructions,
          hasLeadingXhtmlHeadCsp: leadingHeadCspMeta !== null,
          cspContent: cspMeta?.getAttribute('content') ?? null,
          serializedDom,
        };
      });

      expect(frameCheck.pwned).toBeUndefined();
      expect(frameCheck.onError).toBeUndefined();
      expect(frameCheck.svgPwned).toBeUndefined();
      expect(frameCheck.scripts).toBe(0);
      expect(frameCheck.forbiddenElements).toBe(0);
      expect(frameCheck.disallowedLinks).toBe(0);
      expect(frameCheck.inlineHandlers).toEqual([]);
      expect(frameCheck.pingAttrs).toEqual([]);
      expect(frameCheck.attributionsrcAttrs).toEqual([]);
      expect(frameCheck.remoteAttrs).toEqual([]);
      expect(frameCheck.svgDataAttrs).toEqual([]);
      expect(frameCheck.unsafeComputedStyles).toEqual([]);
      expect(frameCheck.unsafeStylesheetRules).toEqual([]);
      expect(frameCheck.remoteCssDirectives).toEqual([]);
      expect(frameCheck.xsltProcessingInstructions).toEqual([]);
      if (fixture.expectLocalStylesheet) {
        expect(frameCheck.localStylesheetLinks).toBeGreaterThanOrEqual(1);
      }
      expect(dialogs).toEqual([]);

      // 2. Assert strict per-document CSP inside <head>, zero CSP-outside-head warnings, and safe iframe sandbox (SEC-01, SEC-02)
      expect(frameCheck.hasLeadingXhtmlHeadCsp).toBe(true);
      expect(frameCheck.cspContent).not.toBeNull();
      assertStrictEpubCsp(frameCheck.cspContent!);
      expect(
        consoleOutputs.filter((msg) => /Content Security Policy.*outside.*head|ignored.*meta.*head/i.test(msg)),
      ).toEqual([]);

      if (fixture.verifyActiveCspFetchBlock) {
        const fetchResult = await chapterFrame.evaluate(async () => {
          try {
            const resp = await fetch(window.location.origin);
            return { blocked: false, status: resp.status };
          } catch (err) {
            return { blocked: true, error: String(err) };
          }
        });
        expect(fetchResult.blocked).toBe(true);
      }

      const iframeElement = await chapterFrame.frameElement();
      const sandboxAttr = await iframeElement.getAttribute('sandbox');
      assertSafeIframeSandbox(sandboxAttr, frameCheck.cspContent);

      // 3. Assert zero remote network requests (SEC-02)
      offlineGuard.assertNoBlockedRequests();

      // 4. Assert zero browser storage or sentinel API key leaks (SEC-05)
      const sentinelAfter = await readSentinelStorage(page);
      expect(sentinelAfter.localStorageKey).toBe(SENTINEL_API_KEY);
      expect(sentinelAfter.idbKey).toBe(SENTINEL_API_KEY);
      assertKeyNotLeaked([frameCheck.serializedDom, ...consoleOutputs, ...postMessages], SENTINEL_API_KEY);
    });
  }
});

test.describe('hostile EPUB archive rejection (SEC-03, SEC-04 parser differentials)', () => {
  const rejectedArchiveFixtures: ReadonlyArray<{
    name: string;
    fileName: string;
    build: () => Buffer;
  }> = [
    {
      name: 'EOCD count mismatch (totalEntries < diskEntries)',
      fileName: 'eocd-count-mismatch.epub',
      build: createEocdCountMismatchEpub,
    },
    {
      name: 'multiple EOCD records',
      fileName: 'multiple-eocd.epub',
      build: createMultipleEocdEpub,
    },
    {
      name: 'ZIP64 locator and sentinel counts',
      fileName: 'zip64-sentinel.epub',
      build: createZip64SentinelEpub,
    },
    {
      name: '0x7075 Unicode Path extra field',
      fileName: 'unicode-path-extra.epub',
      build: createUnicodePathExtraFieldEpub,
    },
    {
      name: 'overlapping local header/payload ranges',
      fileName: 'overlapping-range.epub',
      build: createOverlappingRangeEpub,
    },
    {
      name: 'encrypted ZIP entry flag',
      fileName: 'encrypted-entry.epub',
      build: createEncryptedEntryEpub,
    },
    {
      name: 'quoted > XML attribute hiding OPF traversal',
      fileName: 'quoted-gt-xml.epub',
      build: createQuotedGtXmlAttributeEpub,
    },
    {
      name: 'numeric XML entity OPF traversal',
      fileName: 'numeric-entity-traversal.epub',
      build: createNumericXmlEntityTraversalEpub,
    },
    {
      name: 'external https:// OPF manifest URI',
      fileName: 'external-opf-uri.epub',
      build: createExternalOpfUriEpub,
    },
    {
      name: 'percent-encoded OPF rootfile path',
      fileName: 'percent-encoded-opf-path.epub',
      build: createPercentEncodedOpfPathEpub,
    },
  ];

  for (const fixture of rejectedArchiveFixtures) {
    test(`rejects ${fixture.name} before EPUB loads`, async ({ page, offlineGuard }) => {
      await page.goto('/');

      await page.locator('#epub-file-input').setInputFiles({
        name: fixture.fileName,
        mimeType: 'application/epub+zip',
        buffer: fixture.build(),
      });

      const errorRegion = page.locator('#error-region');
      await expect(errorRegion).toBeVisible();
      await expect(errorRegion).toContainText('Unsafe EPUB archive rejected:');
      await expect(page.locator('#reader-view')).toBeHidden();

      const blobFrames = page.frames().filter((frame) => frame.url().startsWith('blob:'));
      expect(blobFrames).toEqual([]);
      offlineGuard.assertNoBlockedRequests();
    });
  }
});

test.describe('valid EPUB 3 SVG spine and embedded SVG rendering with active CSP', () => {
  test('renders standalone SVG spine chapter in XHTML wrapper with enforced CSP and embedded <img src="...svg">', async ({
    page,
    offlineGuard,
  }) => {
    const consoleOutputs: string[] = [];
    page.on('console', (msg) => {
      consoleOutputs.push(msg.text());
    });

    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'valid-svg-spine-and-embedded.epub',
      mimeType: 'application/epub+zip',
      buffer: createValidSvgSpineAndEmbeddedSvgEpub(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Valid SVG Spine Book' })).toBeVisible();

    // 1. Standalone SVG spine chapter renders visibly inside XHTML wrapper with <head> CSP
    const svgFrame = await waitForBlobChapterFrame(page, 'svg');
    const svgCheck = await svgFrame.evaluate(() => {
      const svg = document.querySelector('svg');
      const rect = svg?.getBoundingClientRect();
      const cspMeta = document.querySelector('head > meta[http-equiv="Content-Security-Policy"]');
      return {
        rootTag: document.documentElement?.localName.toLowerCase() ?? null,
        hasSvg: Boolean(svg),
        width: rect?.width ?? 0,
        height: rect?.height ?? 0,
        cspContent: cspMeta?.getAttribute('content') ?? null,
      };
    });

    expect(svgCheck.rootTag).toBe('html');
    expect(svgCheck.hasSvg).toBe(true);
    expect(svgCheck.width).toBeGreaterThan(0);
    expect(svgCheck.height).toBeGreaterThan(0);
    expect(svgCheck.cspContent).not.toBeNull();
    assertStrictEpubCsp(svgCheck.cspContent!);
    expect(
      consoleOutputs.filter((msg) => /Content Security Policy.*outside.*head|ignored.*meta.*head/i.test(msg)),
    ).toEqual([]);

    // Active CSP enforcement inside standalone SVG spine chapter blocks same-origin fetch()
    const svgFetch = await svgFrame.evaluate(async () => {
      try {
        const resp = await fetch(window.location.origin);
        return { blocked: false, status: resp.status };
      } catch (err) {
        return { blocked: true, error: String(err) };
      }
    });
    expect(svgFetch.blocked).toBe(true);

    // 2. Navigate to chapter 2 and verify embedded <img src="diagram.svg"> renders visibly
    await page.getByRole('button', { name: /next/i }).click();
    const imgFrame = await waitForBlobChapterFrame(page, '#embedded-svg-img');
    await expect
      .poll(
        async () =>
          imgFrame.evaluate(() => {
            const img = document.querySelector('#embedded-svg-img') as HTMLImageElement | null;
            if (!img) return null;
            const rect = img.getBoundingClientRect();
            return {
              complete: img.complete,
              naturalWidth: img.naturalWidth,
              naturalHeight: img.naturalHeight,
              width: rect.width,
              height: rect.height,
            };
          }),
        { timeout: 10_000 },
      )
      .toMatchObject({
        complete: true,
      });

    const imgMetrics = await imgFrame.evaluate(() => {
      const img = document.querySelector('#embedded-svg-img') as HTMLImageElement;
      const rect = img.getBoundingClientRect();
      return {
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight,
        width: rect.width,
        height: rect.height,
      };
    });
    expect(imgMetrics.naturalWidth).toBeGreaterThan(0);
    expect(imgMetrics.naturalHeight).toBeGreaterThan(0);
    expect(imgMetrics.width).toBeGreaterThan(0);
    expect(imgMetrics.height).toBeGreaterThan(0);

    offlineGuard.assertNoBlockedRequests();
  });
});

test.describe('chapter iframe external link blocking', () => {
  test('blocks clicking an external https:// link inside a chapter iframe with zero navigation and zero network requests', async ({
    page,
    offlineGuard,
  }) => {
    const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

    const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:77777777-2222-4333-8444-555555555555</dc:identifier>
    <dc:title>External Link Guard Book</dc:title>
    <dc:creator>Mira Solis</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;

    const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1</title></head>
  <body>
    <h1>Chapter 1</h1>
    <p><a id="external-link" href="https://evil.example/external-page"><span>Visit external site</span></a></p>
  </body>
</html>`;

    const epubBuffer = buildZipBuffer([
      { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
      { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
    ]);

    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'external-link.epub',
      mimeType: 'application/epub+zip',
      buffer: epubBuffer,
    });

    await expect(page.getByRole('heading', { level: 1, name: 'External Link Guard Book' })).toBeVisible();
    const chapterFrame = await waitForBlobChapterFrame(page, '#external-link');

    const pageUrlBefore = page.url();
    const frameUrlBefore = chapterFrame.url();

    // Click the nested inline span inside the external anchor
    await chapterFrame.locator('#external-link span').click();

    // Verify neither the top-level page nor the chapter iframe navigated, and confirmation dialog opened
    expect(page.url()).toBe(pageUrlBefore);
    expect(chapterFrame.url()).toBe(frameUrlBefore);
    await expect(chapterFrame.locator('#external-link')).toBeVisible();
    const dialog = page.locator('#external-link-dialog');
    await expect(dialog).toBeVisible();
    await expect(page.locator('#external-link-dialog-url')).toHaveText('https://evil.example/external-page');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    offlineGuard.assertNoBlockedRequests();
  });

  test('strips disallowed URI schemes while gating mailto: behind confirmation and blocking auxclick with zero navigation or network requests', async ({
    page,
    offlineGuard,
  }) => {
    const popups: string[] = [];
    page.on('popup', (popup) => {
      popups.push(popup.url());
    });

    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'unsafe-scheme-links.epub',
      mimeType: 'application/epub+zip',
      buffer: createUnsafeSchemeLinksEpub(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Katha Security Fixture' })).toBeVisible();
    const chapterFrame = await waitForBlobChapterFrame(page, '#mailto-link');

    // 1. Verify Layer 2 sanitization preserved consent-gated mailto: and safe fragment while stripping disallowed schemes
    const linkAttrs = await chapterFrame.evaluate(() => {
      const xlinkNs = 'http://www.w3.org/1999/xlink';
      const mailto = document.querySelector('#mailto-link');
      const customApp = document.querySelector('#custom-app-link');
      const svgMsdt = document.querySelector('#svg-msdt-link');
      const areaFtp = document.querySelector('#area-ftp-link');
      const safeFrag = document.querySelector('#safe-fragment-link');
      return {
        mailtoHref: mailto?.getAttribute('href') ?? null,
        customAppHref: customApp?.getAttribute('href') ?? null,
        svgMsdtHref: svgMsdt?.getAttribute('href') ?? null,
        svgMsdtXlinkHref: svgMsdt?.getAttributeNS(xlinkNs, 'href') ?? svgMsdt?.getAttribute('xlink:href') ?? null,
        areaFtpHref: areaFtp?.getAttribute('href') ?? null,
        safeFragHref: safeFrag?.getAttribute('href') ?? null,
      };
    });

    expect(linkAttrs.mailtoHref).toBe('mailto:reader@evil.example');
    expect(linkAttrs.customAppHref).toBeNull();
    expect(linkAttrs.svgMsdtHref).toBeNull();
    expect(linkAttrs.svgMsdtXlinkHref).toBeNull();
    expect(linkAttrs.areaFtpHref).toBeNull();
    expect(linkAttrs.safeFragHref).toBe('#footnote-1');

    const pageUrlBefore = page.url();
    const frameUrlBefore = chapterFrame.url();

    // 2. Primary and middle clicks on stripped elements cause zero navigation, popups, or dialog
    for (const selector of ['#custom-app-link', '#svg-msdt-link']) {
      await chapterFrame.locator(selector).click();
      await chapterFrame.locator(selector).click({ button: 'middle' });
    }
    await expect(page.locator('#external-link-dialog')).toBeHidden();

    // Middle-clicking a consent-gated mailto: link must NOT bypass consent or open the dialog
    await chapterFrame.locator('#mailto-link').click({ button: 'middle' });
    await expect(page.locator('#external-link-dialog')).toBeHidden();

    // Primary clicking a consent-gated mailto: link opens the confirmation dialog without navigating
    await chapterFrame.locator('#mailto-link').click();
    await expect(page.locator('#external-link-dialog')).toBeVisible();
    await expect(page.locator('#external-link-dialog-url')).toHaveText('mailto:reader@evil.example');
    await page.locator('#external-link-cancel-button').click();
    await expect(page.locator('#external-link-dialog')).toBeHidden();

    // 3. Verify attachChapterLinkHandler intercepts click and auxclick on a[href], SVG a[*|href], and area[href]
    const interceptionCheck = await chapterFrame.evaluate(() => {
      const xlinkNs = 'http://www.w3.org/1999/xlink';
      const mailto = document.querySelector('#mailto-link')!;
      const svgMsdt = document.querySelector('#svg-msdt-link')!;
      const areaFtp = document.querySelector('#area-ftp-link')!;
      const safeFrag = document.querySelector('#safe-fragment-link')!;

      // Temporarily restore attributes inside the live frame to test Layer 3 link handler defense-in-depth
      mailto.setAttribute('href', 'mailto:reader@evil.example');
      svgMsdt.setAttributeNS(xlinkNs, 'xlink:href', 'ms-msdt:/id%20PCWDiagnostic');
      areaFtp.setAttribute('href', 'ftp://evil.example/download.zip');

      const dispatchAndCheck = (el: Element, eventType: 'click' | 'auxclick'): boolean => {
        const evt = new MouseEvent(eventType, { bubbles: true, cancelable: true, button: eventType === 'auxclick' ? 1 : 0 });
        el.dispatchEvent(evt);
        return evt.defaultPrevented;
      };

      return {
        mailtoClickPrevented: dispatchAndCheck(mailto, 'click'),
        mailtoAuxPrevented: dispatchAndCheck(mailto, 'auxclick'),
        svgClickPrevented: dispatchAndCheck(svgMsdt, 'click'),
        svgAuxPrevented: dispatchAndCheck(svgMsdt, 'auxclick'),
        areaClickPrevented: dispatchAndCheck(areaFtp, 'click'),
        areaAuxPrevented: dispatchAndCheck(areaFtp, 'auxclick'),
        safeFragAuxPrevented: dispatchAndCheck(safeFrag, 'auxclick'),
      };
    });

    expect(interceptionCheck).toEqual({
      mailtoClickPrevented: true,
      mailtoAuxPrevented: true,
      svgClickPrevented: true,
      svgAuxPrevented: true,
      areaClickPrevented: true,
      areaAuxPrevented: true,
      safeFragAuxPrevented: true,
    });

    // Dismiss the dialog opened by the synthetic mailto click above
    await page.keyboard.press('Escape');
    await expect(page.locator('#external-link-dialog')).toBeHidden();

    // Also perform a real Playwright middle-click on the safe fragment link
    await chapterFrame.locator('#safe-fragment-link').click({ button: 'middle' });

    expect(page.url()).toBe(pageUrlBefore);
    expect(chapterFrame.url()).toBe(frameUrlBefore);
    expect(popups).toEqual([]);
    offlineGuard.assertNoBlockedRequests();
  });

  test('gates external link clicks in scrolled-continuous FoliateRoll with offscreen loading="lazy" image without 4s stall or remote requests', async ({
    page,
    offlineGuard,
  }) => {
    const popups: string[] = [];
    page.on('popup', (popup) => {
      popups.push(popup.url());
    });

    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'roll-lazy-image-external-link.epub',
      mimeType: 'application/epub+zip',
      buffer: createRollLazyImageExternalLinkEpub(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Roll Lazy Image Link Race Fixture' })).toBeVisible();
    await expect(page.locator('foliate-roll')).toBeVisible();
    await expect(page.locator('foliate-roll')).toHaveAttribute('mode', 'continuous');

    // Wait for chapter 2's blob: frame to mount with the external link while its offscreen lazy image is still unloaded
    const chapter2Frame = await waitForBlobChapterFrame(page, '#roll-external-link');

    const pageUrlBefore = page.url();
    const frameUrlBefore = chapter2Frame.url();

    // Middle-clicking immediately after mount must not navigate, open a popup, or bypass consent
    await chapter2Frame.locator('#roll-external-link').click({ button: 'middle' });
    await expect(page.locator('#external-link-dialog')).toBeHidden();
    expect(page.url()).toBe(pageUrlBefore);
    expect(chapter2Frame.url()).toBe(frameUrlBefore);

    // Primary clicking immediately after mount must open the consent dialog with zero navigation or remote requests
    await chapter2Frame.locator('#roll-external-link').click();
    const dialog = page.locator('#external-link-dialog');
    await expect(dialog).toBeVisible();
    await expect(page.locator('#external-link-dialog-url')).toHaveText('https://evil.example/roll-race');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    expect(page.url()).toBe(pageUrlBefore);
    expect(chapter2Frame.url()).toBe(frameUrlBefore);
    expect(popups).toEqual([]);
    offlineGuard.assertNoBlockedRequests();
  });
});

test.describe('internal data-katha-* attribute isolation (SEC-01)', () => {
  test('strips spoofed data-katha-* attributes so crafted EPUBs cannot block reader styles or spoof internal state', async ({
    page,
    offlineGuard,
  }) => {
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'spoofed-data-katha-attrs.epub',
      mimeType: 'application/epub+zip',
      buffer: createSpoofedDataKathaAttrsEpub(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Katha Security Fixture' })).toBeVisible();
    const chapterFrame = await waitForBlobChapterFrame(page, '#spoofed-character-el');

    const inspected = await chapterFrame.evaluate(() => {
      const spoofedLink = document.querySelector('#spoofed-reader-styles');
      const readerStylesLinks = Array.from(document.head.querySelectorAll('link[data-katha-reader-styles]'));
      const adoptedReaderStylesCount = Array.isArray(document.adoptedStyleSheets)
        ? document.adoptedStyleSheets.length
        : 0;
      const charEl = document.querySelector('#spoofed-character-el');
      const img = document.querySelector('#spoofed-img');
      const readAloudSpan = document.querySelector('#spoofed-read-aloud');
      return {
        spoofedLinkHasReaderStyles: spoofedLink?.hasAttribute('data-katha-reader-styles') ?? null,
        spoofedLinkDataFootnote: spoofedLink?.getAttribute('data-footnote') ?? null,
        readerStylesCount: adoptedReaderStylesCount + readerStylesLinks.length,
        readerStylesHasPrintMedia: readerStylesLinks.some((link) => link.getAttribute('media') === 'print'),
        rootDataKatha: document.documentElement.getAttribute('data-katha'),
        rootNsHashBound: document.documentElement.getAttribute('x:data-katha-hash-focus-bound'),
        charNameAttr: charEl?.getAttribute('data-katha-character-name') ?? null,
        charIdAttr: charEl?.getAttribute('data-katha-character-id') ?? null,
        charNsIdAttr: charEl?.getAttribute('x:data-katha-character-id') ?? null,
        charDataFootnote: charEl?.getAttribute('data-footnote') ?? null,
        charInlineStyleMarker: charEl?.getAttribute('data-katha-style') ?? null,
        imgAriaDetailsBound: img?.getAttribute('data-katha-aria-details-bound') ?? null,
        readAloudAttr: readAloudSpan?.getAttribute('data-katha-read-aloud') ?? null,
        readAloudWordAttr: readAloudSpan?.getAttribute('data-katha-read-aloud-word') ?? null,
        readAloudStyleAttr: readAloudSpan?.getAttribute('data-katha-style') ?? null,
      };
    });

    // Spoofed <link rel="stylesheet" media="print"> lost data-katha-reader-styles, and Katha injected its own reader stylesheet
    expect(inspected.spoofedLinkHasReaderStyles).toBe(false);
    expect(inspected.spoofedLinkDataFootnote).toBe('keep-link');
    expect(inspected.readerStylesCount).toBe(1);
    expect(inspected.readerStylesHasPrintMedia).toBe(false);

    // Non-Katha data-* and data-katha (no trailing hyphen) are preserved
    expect(inspected.rootDataKatha).toBe('root-keep');
    expect(inspected.rootNsHashBound).toBeNull();
    expect(inspected.charDataFootnote).toBe('keep-note');

    // All spoofed data-katha-* attributes on body elements, <img>, and <span> are stripped
    expect(inspected.charNameAttr).toBeNull();
    expect(inspected.charIdAttr).toBeNull();
    expect(inspected.charNsIdAttr).toBeNull();
    expect(inspected.imgAriaDetailsBound).toBeNull();
    expect(inspected.readAloudAttr).toBeNull();
    expect(inspected.readAloudWordAttr).toBeNull();
    expect(inspected.readAloudStyleAttr).toBeNull();

    // Fresh inline style marker still applies to element with style="font-weight: 700;"
    expect(inspected.charInlineStyleMarker).toMatch(/^s\d+$/);

    offlineGuard.assertNoBlockedRequests();
  });
});

test.describe('CSS dynamic value substitution in URL functions (SEC-02)', () => {
  test('neutralizes var(), env(), and attr() inside image-set(), -webkit-image-set(), src(), and image() with zero remote requests', async ({
    page,
    offlineGuard,
  }) => {
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'css-dynamic-url-functions.epub',
      mimeType: 'application/epub+zip',
      buffer: createCssDynamicUrlFunctionsEpub(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Katha Security Fixture' })).toBeVisible();
    const chapterFrame = await waitForBlobChapterFrame(page, '#v-imgset-remote');

    const inspected = await chapterFrame.evaluate(() => {
      const blockedIds = [
        'v-imgset-remote',
        'v-imgset-svg',
        'v-webkit-svg',
        'v-src-remote',
        'v-image-svg',
        'v-env-imgset',
        'v-attr-src',
        'v-escaped-var',
        'v-inline-var',
      ];
      const blockedBackgrounds: Record<string, string> = {};
      for (const id of blockedIds) {
        const el = document.getElementById(id);
        blockedBackgrounds[id] = el ? window.getComputedStyle(el).backgroundImage : 'missing';
      }
      const mixedEl = document.getElementById('v-mixed-fallback');
      const safeColorEl = document.getElementById('v-safe-var-color');
      const cspMeta = document.querySelector('head > meta[http-equiv="Content-Security-Policy"]');
      return {
        pwned: (window as unknown as Record<string, unknown>).__kathaPwned,
        blockedBackgrounds,
        mixedBackground: mixedEl ? window.getComputedStyle(mixedEl).backgroundImage : 'missing',
        safeColor: safeColorEl ? window.getComputedStyle(safeColorEl).color : 'missing',
        cspContent: cspMeta?.getAttribute('content') ?? null,
      };
    });

    expect(inspected.pwned).toBeUndefined();
    expect(inspected.cspContent).not.toBeNull();
    assertStrictEpubCsp(inspected.cspContent!);

    for (const [id, bg] of Object.entries(inspected.blockedBackgrounds)) {
      expect(bg, `Expected neutralized background-image for #${id}`).toBe('none');
    }

    // Mixed image-set() drops var(--u-remote) and preserves the safe local blob: PNG fallback
    expect(inspected.mixedBackground).not.toBe('none');
    expect(inspected.mixedBackground).toContain('blob:');
    expect(inspected.mixedBackground).not.toMatch(/evil\.example|data:\s*image\/svg\+xml/i);

    // Benign non-URL var() in color property remains functional
    expect(inspected.safeColor).toBe('rgb(17, 34, 51)');

    offlineGuard.assertNoBlockedRequests();
  });
});

test.describe('deeply nested XHTML and NAV anchor ingress resilience (SEC-03)', () => {
  test('handles 15,000-level nested chapter XHTML without RangeError or uncaught page errors', async ({
    page,
    offlineGuard,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'deeply-nested-chapter-xhtml.epub',
      mimeType: 'application/epub+zip',
      buffer: createDeeplyNestedChapterXhtmlEpub(),
    });

    // Chromium's XML parser enforces its own ~256 nesting limit and surfaces a parsererror,
    // which Katha reports cleanly in #error-region without crashing or throwing RangeError.
    await expect(page.locator('#error-region')).toContainText(/malformed XHTML/i, { timeout: 10_000 });
    expect(pageErrors).toEqual([]);
    offlineGuard.assertNoBlockedRequests();
  });

  test('opens 15,000-level nested text/html chapter without RangeError, caps DOM depth to MAX_SANITIZE_DOM_DEPTH, and strips deep scripts', async ({
    page,
    offlineGuard,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const openDivs = '<div>'.repeat(15_000);
    const closeDivs = '</div>'.repeat(15_000);
    const htmlChapter = `<!doctype html>
<html lang="en">
  <head><title>Deep HTML Chapter</title></head>
  <body>
    <h1>Deep HTML Chapter Fixture</h1>
    <p id="shallow-readable">Readable opening paragraph before deep nesting.</p>
    ${openDivs}<p onclick="window.__kathaPwned = true">Deep leaf text</p><script>window.__kathaPwned = true;</script>${closeDivs}
  </body>
</html>`;
    const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000099</dc:identifier>
    <dc:title>Deep HTML Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="ch1" href="chapter1.html" media-type="text/html"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;
    const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;
    const deepHtmlEpub = buildZipBuffer([
      { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
      { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/content.opf', data: opf, method: ZIP_METHOD_DEFLATE },
      { name: 'OEBPS/chapter1.html', data: htmlChapter, method: ZIP_METHOD_STORE },
    ]);

    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'deeply-nested-chapter-html.epub',
      mimeType: 'application/epub+zip',
      buffer: deepHtmlEpub,
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Deep HTML Fixture' })).toBeVisible();
    const chapterFrame = await waitForBlobChapterFrame(page, '#shallow-readable');

    const inspected = await chapterFrame.evaluate(() => {
      const cspMeta = document.querySelector('head > meta[http-equiv="Content-Security-Policy"]');
      let maxDepth = 0;
      const stack: Array<{ el: Element; depth: number }> = [{ el: document.documentElement, depth: 1 }];
      while (stack.length > 0) {
        const { el, depth } = stack.pop()!;
        if (depth > maxDepth) maxDepth = depth;
        for (let i = el.children.length - 1; i >= 0; i--) {
          stack.push({ el: el.children[i]!, depth: depth + 1 });
        }
      }
      return {
        pwned: (window as unknown as Record<string, unknown>).__kathaPwned,
        shallowText: document.getElementById('shallow-readable')?.textContent ?? null,
        scriptCount: document.querySelectorAll('script').length,
        cspContent: cspMeta?.getAttribute('content') ?? null,
        maxDepth,
      };
    });

    expect(pageErrors).toEqual([]);
    expect(inspected.pwned).toBeUndefined();
    expect(inspected.shallowText).toContain('Readable opening paragraph');
    expect(inspected.scriptCount).toBe(0);
    expect(inspected.cspContent).not.toBeNull();
    assertStrictEpubCsp(inspected.cspContent!);
    expect(inspected.maxDepth).toBeLessThanOrEqual(MAX_SANITIZE_DOM_DEPTH);

    offlineGuard.assertNoBlockedRequests();
  });

  test('opens 15,000-level nested NAV anchor EPUB without RangeError', async ({ page, offlineGuard }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'deeply-nested-nav-anchor.epub',
      mimeType: 'application/epub+zip',
      buffer: createDeeplyNestedNavAnchorEpub(),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Katha Security Fixture' })).toBeVisible();
    const chapterFrame = await waitForBlobChapterFrame(page, '#media');
    expect(await chapterFrame.evaluate(() => document.body.textContent ?? '')).toContain(
      'Chapter content loaded safely.',
    );
    expect(pageErrors).toEqual([]);
    offlineGuard.assertNoBlockedRequests();
  });

  test('opens 100-level nested NAV anchor EPUB without RangeError and loads TOC cleanly', async ({
    page,
    offlineGuard,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    // 100-level nested NAV anchor (passes Chromium XML parser, exceeds NAV_LIMITS.maxDepth = 16):
    // parses NAV iteratively and renders both TOC labels cleanly
    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'deeply-nested-nav-anchor-100.epub',
      mimeType: 'application/epub+zip',
      buffer: createDeeplyNestedNavAnchorEpub(100),
    });

    await expect(page.getByRole('heading', { level: 1, name: 'Katha Security Fixture' })).toBeVisible();
    const chapterFrame = await waitForBlobChapterFrame(page, '#media');
    expect(await chapterFrame.evaluate(() => document.body.textContent ?? '')).toContain(
      'Chapter content loaded safely.',
    );

    await page.locator('#toc-toggle').click();
    const tocPanel = page.locator('#toc-panel');
    await expect(tocPanel).toBeVisible();
    await expect(tocPanel).toContainText('Deep Text Anchor');
    await expect(tocPanel).toContainText('Media Prefix');

    expect(pageErrors).toEqual([]);
    offlineGuard.assertNoBlockedRequests();
  });
});
