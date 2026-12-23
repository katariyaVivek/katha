import type { Frame, Page } from '@playwright/test';
import {
  assertKeyNotLeaked,
  assertSafeIframeSandbox,
  assertStrictEpubCsp,
} from '../test/security/contract';
import {
  createEncryptedEntryEpub,
  createEocdCountMismatchEpub,
  createExternalOpfUriEpub,
  createInlineScriptEpub,
  createJavascriptLinkEpub,
  createLinkPreloadImagesrcsetEpub,
  createMultipleEocdEpub,
  createNumericXmlEntityTraversalEpub,
  createObfuscatedCssUrlEpub,
  createOverlappingRangeEpub,
  createPingAndFramesEpub,
  createQuotedGtXmlAttributeEpub,
  createRemoteResourceEpub,
  createStyleImportMxssHtmlCharsetEpub,
  createTemplateBypassEpub,
  createUnicodePathExtraFieldEpub,
  createZip64SentinelEpub,
} from '../test/security/fixtures';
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

async function waitForBlobChapterFrame(page: Page): Promise<Frame> {
  let chapterFrame: Frame | null = null;
  await expect
    .poll(
      async () => {
        for (const frame of page.frames()) {
          if (!frame.url().startsWith('blob:')) continue;
          try {
            const hasHeading = await frame.evaluate(() => Boolean(document.querySelector('h1')));
            if (hasHeading) {
              chapterFrame = frame;
              return true;
            }
          } catch {
            // Still loading
          }
        }
        return false;
      },
      { timeout: 10_000, message: 'Expected rendered blob: chapter iframe' },
    )
    .toBe(true);
  return chapterFrame!;
}

test.describe('hostile EPUB defense-in-depth security (SEC-01, SEC-02, SEC-05)', () => {
  const hostileFixtures: ReadonlyArray<{
    name: string;
    fileName: string;
    build: () => Buffer;
    clickInteractiveElements?: boolean;
    expectLocalStylesheet?: boolean;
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
      const chapterFrame = await waitForBlobChapterFrame(page);

      // Click links and buttons inside javascript-link fixture to verify neutralized handlers
      if (fixture.clickInteractiveElements) {
        const links = chapterFrame.locator('a');
        const linkCount = await links.count();
        for (let i = 0; i < linkCount; i++) {
          await links.nth(i).click();
        }
        const buttons = chapterFrame.locator('button');
        const buttonCount = await buttons.count();
        for (let i = 0; i < buttonCount; i++) {
          await buttons.nth(i).click();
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
          'template, frame, frameset, meta[http-equiv="refresh" i]',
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
        const remoteAttrs: string[] = [];
        for (const el of Array.from(document.querySelectorAll('*'))) {
          for (const attr of Array.from(el.attributes)) {
            const local = attr.localName.toLowerCase();
            if (local.startsWith('on')) {
              inlineHandlers.push(`${el.tagName}:${attr.name}`);
            }
            if (local === 'ping') {
              pingAttrs.push(`${el.tagName}:${attr.value}`);
            }
            if (/evil\.example/i.test(attr.value)) {
              remoteAttrs.push(`${el.tagName}[${attr.name}]=${attr.value}`);
            }
          }
        }
        const remoteCssDirectives = Array.from(document.querySelectorAll('style'))
          .map((styleEl) => styleEl.textContent ?? '')
          .filter((css) => /(?:@import|url\s*\(|image-set\s*\(|src\s*\()[^;)}]*evil\.example/i.test(css));
        const cspMeta = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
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
          remoteAttrs,
          remoteCssDirectives,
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
      expect(frameCheck.remoteAttrs).toEqual([]);
      expect(frameCheck.remoteCssDirectives).toEqual([]);
      if (fixture.expectLocalStylesheet) {
        expect(frameCheck.localStylesheetLinks).toBeGreaterThanOrEqual(1);
      }
      expect(dialogs).toEqual([]);

      // 2. Assert strict per-document CSP and safe iframe sandbox (SEC-01, SEC-02)
      expect(frameCheck.cspContent).not.toBeNull();
      assertStrictEpubCsp(frameCheck.cspContent!);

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
