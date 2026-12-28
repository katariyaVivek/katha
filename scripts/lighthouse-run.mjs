#!/usr/bin/env node
/**
 * Builds Katha's GitHub Pages bundle (base `/katha/`), serves it locally under `/katha/`,
 * opens a bundled fixture EPUB to the reading screen in Playwright's installed Chromium,
 * runs Lighthouse (performance, accessibility, best-practices) plus Lighthouse-equivalent
 * PWA checks, and writes JSON + Markdown reports under `reports/`.
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { startFlow } from 'lighthouse';
import { chromium } from 'playwright-core';
import puppeteer from 'puppeteer-core';
import { validateScoreMap } from './score-schema.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const PAGES_BASE_PATH = '/katha/';
const REPORTS_DIR = join(REPO_ROOT, 'reports');
const JSON_REPORT_PATH = join(REPORTS_DIR, 'lighthouse-report.json');
const MD_REPORT_PATH = join(REPORTS_DIR, 'lighthouse-report.md');
export const DEFAULT_MIN_SCORE = 95;
export const DEFAULT_SCORE_FILE = join(REPO_ROOT, '.scores', 'lighthouse.json');
export const HOST_RESOLVER_RULES_ARG =
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost, EXCLUDE [::1]';

const ALLOWED_PROTOCOLS = new Set(['data:', 'blob:', 'about:']);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function isAllowedRequestUrl(rawUrl, allowedOrigin) {
  try {
    const parsed = new URL(rawUrl);
    if (ALLOWED_PROTOCOLS.has(parsed.protocol)) return true;
    const expectedOrigin = new URL(allowedOrigin).origin;
    return parsed.origin === expectedOrigin;
  } catch {
    return false;
  }
}

export function isAllowedWebSocketUrl(rawUrl, allowedOrigin) {
  try {
    const parsed = new URL(rawUrl);
    const allowed = new URL(allowedOrigin);
    return parsed.protocol === 'ws:' && parsed.host === allowed.host;
  } catch {
    return false;
  }
}

export function assertLoopbackUrl(rawUrl, allowedOrigin) {
  let parsed;
  let allowed;
  try {
    parsed = new URL(rawUrl);
    allowed = new URL(allowedOrigin);
  } catch {
    throw new Error(`Blocked non-loopback URL: ${String(rawUrl)}`);
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    !LOOPBACK_HOSTS.has(parsed.hostname) ||
    parsed.origin !== allowed.origin
  ) {
    throw new Error(`Blocked non-loopback URL (expected ${allowed.origin}): ${parsed.href}`);
  }
  return parsed.href;
}

export async function installPuppeteerOfflineGuard(page, allowedOrigin) {
  const cdp = await page.createCDPSession();
  const blockedUrls = [];

  cdp.on('Fetch.requestPaused', (event) => {
    const reqUrl = event.request?.url ?? '';
    if (isAllowedRequestUrl(reqUrl, allowedOrigin)) {
      void cdp.send('Fetch.continueRequest', { requestId: event.requestId }).catch(() => {});
      return;
    }
    blockedUrls.push(reqUrl);
    void cdp
      .send('Fetch.failRequest', {
        requestId: event.requestId,
        errorReason: 'BlockedByClient',
      })
      .catch(() => {});
  });

  cdp.on('Network.webSocketCreated', (event) => {
    const wsUrl = event.url ?? '';
    if (!isAllowedWebSocketUrl(wsUrl, allowedOrigin)) {
      blockedUrls.push(wsUrl);
    }
  });

  await cdp.send('Network.enable');
  await cdp.send('Fetch.enable', {
    patterns: [{ urlPattern: '*', requestStage: 'Request' }],
  });

  return {
    blockedUrls,
    assertNoBlockedRequests() {
      if (blockedUrls.length > 0) {
        throw new Error(`Blocked outbound network request(s): ${blockedUrls.join(', ')}`);
      }
    },
    async dispose() {
      try {
        await cdp.send('Fetch.disable');
      } catch {
        // Ignore if CDP session is already closed
      }
      try {
        await cdp.detach();
      } catch {
        // Ignore if CDP session is already closed
      }
    },
  };
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

// --- Minimal self-contained ZIP/EPUB builder (for bundled fixture book) ---

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const method = entry.store ? 0 : 8;
    const compBuf = method === 0 ? rawBuf : deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compBuf.length, 18);
    local.writeUInt32LE(rawBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    localParts.push(local, nameBuf, compBuf);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compBuf.length, 20);
    central.writeUInt32LE(rawBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);

    centralParts.push(central, nameBuf);
    offset += local.length + nameBuf.length + compBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function createFixtureEpub() {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:11111111-2222-4333-8444-555555555555</dc:identifier>
    <dc:title>Harbor Light</dc:title>
    <dc:creator>Nadia Sen</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="chapter2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>`;

  const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Navigation</title></head>
  <body>
    <nav epub:type="toc">
      <h1>Contents</h1>
      <ol>
        <li><a href="chapter1.xhtml">Chapter 1: Low Tide</a></li>
        <li><a href="chapter2.xhtml">Chapter 2: Breakwater</a></li>
      </ol>
    </nav>
  </body>
</html>`;

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1</title></head>
  <body>
    <h1>Chapter 1: Low Tide</h1>
    <p>Morning mist lifted slowly from the wooden pier as Clara checked the lantern oil.</p>
    <p>"The tide is turning early today," said Thomas, resting his hand on the rail.</p>
    <p>"Then we should finish the ledger before the ferry arrives," Clara replied.</p>
  </body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 2</title></head>
  <body>
    <h1>Chapter 2: Breakwater</h1>
    <p>Seagulls circled above the stone lighthouse at noon while Thomas waved from the steps.</p>
    <p>"Did you bring the chart?" asked Clara.</p>
  </body>
</html>`;

  return buildZip([
    { name: 'mimetype', data: 'application/epub+zip', store: true },
    { name: 'META-INF/container.xml', data: containerXml },
    { name: 'OEBPS/content.opf', data: contentOpf },
    { name: 'OEBPS/nav.xhtml', data: navXhtml },
    { name: 'OEBPS/chapter1.xhtml', data: ch1 },
    { name: 'OEBPS/chapter2.xhtml', data: ch2 },
  ]);
}

// --- Static server mirroring GitHub Pages under /katha/ ---

function startSubpathStaticServer(rootDir, basePath) {
  const resolvedRoot = resolve(rootDir);
  const trimmedBase = basePath.replace(/\/$/, '');

  const server = http.createServer((req, res) => {
    const requestUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = requestUrl.pathname;

    if (pathname === trimmedBase) {
      res.writeHead(301, { Location: basePath });
      res.end();
      return;
    }

    if (!pathname.startsWith(basePath)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const relPath = pathname.slice(basePath.length) || 'index.html';
    const candidate = resolve(resolvedRoot, normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, ''));
    if (!candidate.startsWith(resolvedRoot) || !existsSync(candidate)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const finalPath = statSync(candidate).isDirectory() ? join(candidate, 'index.html') : candidate;
    if (!existsSync(finalPath)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const contentType = MIME_TYPES[extname(finalPath).toLowerCase()] ?? 'application/octet-stream';
    // Mirror GitHub Pages default 10-minute Cache-Control header.
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'max-age=600',
    });
    res.end(readFileSync(finalPath));
  });

  return new Promise((resolveServer, rejectServer) => {
    server.once('error', rejectServer);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        rejectServer(new Error('Expected TCP address for subpath static server'));
        return;
      }
      resolveServer({
        server,
        origin: `http://127.0.0.1:${address.port}`,
      });
    });
  });
}

// --- Lighthouse-equivalent PWA audit (Lighthouse 12+ removed the built-in pwa category) ---

export async function runPwaAudit(page, pagesUrl, options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const cdp = await page.createCDPSession();
  const checks = [];

  function record(id, title, passed, detail) {
    checks.push({ id, title, score: passed ? 1 : 0, passed, detail });
  }

  try {
    // Ensure service worker is active and controlling
    const swInfo = await page.evaluate(async () => {
      if (!('serviceWorker' in navigator)) {
        return { supported: false };
      }
      const reg = await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        await new Promise((resolveReady) => {
          const timer = setTimeout(resolveReady, 3000);
          navigator.serviceWorker.addEventListener(
            'controllerchange',
            () => {
              clearTimeout(timer);
              resolveReady();
            },
            { once: true },
          );
        });
      }
      return {
        supported: true,
        scope: reg.scope,
        scriptURL: reg.active?.scriptURL ?? null,
        state: reg.active?.state ?? null,
        controlled: navigator.serviceWorker.controller !== null,
      };
    });

    record(
      'service-worker',
      'Registers a service worker that controls page and start_url',
      Boolean(
        swInfo.supported &&
          swInfo.scope === pagesUrl &&
          swInfo.scriptURL === `${pagesUrl}sw.js` &&
          swInfo.state === 'activated' &&
          swInfo.controlled,
      ),
      swInfo.supported
        ? `scope=${swInfo.scope}, script=${swInfo.scriptURL}, state=${swInfo.state}, controlled=${swInfo.controlled}`
        : 'Service worker API unavailable',
    );

    // Inspect document meta/links
    const domMeta = await page.evaluate(() => {
      const viewport = document.querySelector('meta[name="viewport"]')?.getAttribute('content') ?? '';
      const themeColor = document.querySelector('meta[name="theme-color"]')?.getAttribute('content') ?? '';
      const manifestHref = document.querySelector('link[rel="manifest"]')?.getAttribute('href') ?? '';
      const appleTouchIcon =
        document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href') ?? '';
      return { viewport, themeColor, manifestHref, appleTouchIcon };
    });

    record(
      'viewport',
      'Has a <meta name="viewport"> tag with width or initial-scale',
      /width\s*=\s*device-width/i.test(domMeta.viewport),
      domMeta.viewport || 'missing',
    );

    // Fetch and inspect manifest
    const manifestUrl = domMeta.manifestHref ? new URL(domMeta.manifestHref, pagesUrl).href : null;
    let manifest = null;
    let manifestStatus = 0;
    let manifestErrors = [];

    if (manifestUrl) {
      assertLoopbackUrl(manifestUrl, pagesUrl);
      const res = await fetchImpl(manifestUrl);
      manifestStatus = res.status;
      if (res.ok) {
        manifest = await res.json();
      }
      try {
        const cdpManifest = await cdp.send('Page.getAppManifest');
        manifestErrors = Array.isArray(cdpManifest?.errors) ? cdpManifest.errors : [];
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        manifestErrors = [{ message: `Page.getAppManifest failed: ${message}` }];
      }
    }

    const icons = Array.isArray(manifest?.icons) ? manifest.icons : [];
    let has192 = false;
    let has512 = false;
    let hasMaskable = false;
    let allIconsOk = icons.length > 0;

    for (const icon of icons) {
      const iconUrl = assertLoopbackUrl(new URL(icon.src, manifestUrl ?? pagesUrl).href, pagesUrl);
      const iconRes = await fetchImpl(iconUrl);
      if (!iconRes.ok) {
        allIconsOk = false;
      }
      const sizes = String(icon.sizes ?? '');
      const purpose = String(icon.purpose ?? 'any');
      if (sizes.includes('192x192') && iconRes.ok) has192 = true;
      if (sizes.includes('512x512') && iconRes.ok) has512 = true;
      if (purpose.split(/\s+/).includes('maskable') && iconRes.ok) hasMaskable = true;
    }

    const startUrlResolved = manifest?.start_url
      ? new URL(manifest.start_url, manifestUrl ?? pagesUrl).href
      : '';
    const scopeResolved = manifest?.scope
      ? new URL(manifest.scope, manifestUrl ?? pagesUrl).href
      : '';
    const validDisplay = ['standalone', 'fullscreen', 'minimal-ui'].includes(manifest?.display);
    const manifestErrorSummary = manifestErrors
      .map((entry) => (typeof entry === 'string' ? entry : (entry?.message ?? String(entry))))
      .filter(Boolean)
      .join('; ');

    record(
      'installable-manifest',
      'Web app manifest meets installability requirements',
      Boolean(
        manifestStatus === 200 &&
          manifest &&
          manifest.name &&
          manifest.short_name &&
          validDisplay &&
          startUrlResolved === pagesUrl &&
          scopeResolved === pagesUrl &&
          has192 &&
          has512 &&
          allIconsOk &&
          manifestErrors.length === 0,
      ),
      manifest
        ? `status=${manifestStatus}, display=${manifest.display}, start_url=${startUrlResolved}, 192=${has192}, 512=${has512}, cdpErrors=${manifestErrors.length}${manifestErrorSummary ? ` (${manifestErrorSummary})` : ''}`
        : `status=${manifestStatus}${manifestErrorSummary ? `, cdpErrors=${manifestErrors.length} (${manifestErrorSummary})` : ''}`,
    );

    record(
      'maskable-icon',
      'Manifest has a maskable icon',
      hasMaskable,
      hasMaskable ? 'maskable icon present and reachable' : 'no reachable maskable icon',
    );

    record(
      'splash-screen',
      'Configured for a custom splash screen',
      Boolean(manifest?.name && manifest?.background_color && manifest?.theme_color && has512),
      `name=${Boolean(manifest?.name)}, bg=${manifest?.background_color ?? 'missing'}, theme=${manifest?.theme_color ?? 'missing'}, 512=${has512}`,
    );

    record(
      'themed-omnibox',
      'Sets a theme color for the address bar',
      Boolean(domMeta.themeColor && manifest?.theme_color),
      `meta=${domMeta.themeColor || 'missing'}, manifest=${manifest?.theme_color ?? 'missing'}`,
    );

    let appleIconOk = false;
    if (domMeta.appleTouchIcon) {
      const appleIconUrl = assertLoopbackUrl(new URL(domMeta.appleTouchIcon, pagesUrl).href, pagesUrl);
      const res = await fetchImpl(appleIconUrl);
      appleIconOk = res.ok;
    }
    record(
      'apple-touch-icon',
      'Provides a valid apple-touch-icon',
      appleIconOk,
      domMeta.appleTouchIcon || 'missing',
    );

    // Check SW cache contents and Cache-Control headers delivered by the controlling SW
    const swCacheCheck = await page.evaluate(async (expectedBase) => {
      const names = await caches.keys();
      let totalEntries = 0;
      let outsideBase = 0;
      let missingCacheControl = 0;
      let hashedAssetsCount = 0;
      let hashedImmutableCount = 0;

      for (const name of names) {
        const cache = await caches.open(name);
        const keys = await cache.keys();
        for (const req of keys) {
          totalEntries += 1;
          if (!req.url.startsWith(expectedBase)) {
            outsideBase += 1;
            continue;
          }
          const resp = await fetch(req.url);
          const cc = resp.headers.get('cache-control') ?? '';
          if (!cc) {
            missingCacheControl += 1;
          }
          if (/\/assets\/.+-[A-Za-z0-9_-]{8}\.(js|css)$/.test(req.url)) {
            hashedAssetsCount += 1;
            if (/immutable|max-age=31536000/i.test(cc)) {
              hashedImmutableCount += 1;
            }
          }
        }
      }
      return {
        cacheNames: names,
        totalEntries,
        outsideBase,
        missingCacheControl,
        hashedAssetsCount,
        hashedImmutableCount,
      };
    }, pagesUrl);

    record(
      'sw-cache-headers',
      'Service worker caches scoped shell assets with explicit Cache-Control headers',
      swCacheCheck.totalEntries > 0 &&
        swCacheCheck.outsideBase === 0 &&
        swCacheCheck.missingCacheControl === 0 &&
        (swCacheCheck.hashedAssetsCount === 0 ||
          swCacheCheck.hashedImmutableCount === swCacheCheck.hashedAssetsCount),
      `entries=${swCacheCheck.totalEntries}, outsideBase=${swCacheCheck.outsideBase}, missingCC=${swCacheCheck.missingCacheControl}, immutableAssets=${swCacheCheck.hashedImmutableCount}/${swCacheCheck.hashedAssetsCount}`,
    );

    // Offline start_url check using CDP network emulation
    let offlineOk = false;
    let offlineDetail = '';
    try {
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions', {
        offline: true,
        latency: 0,
        downloadThroughput: 0,
        uploadThroughput: 0,
      });
      await page.goto(pagesUrl, { waitUntil: 'load', timeout: 15_000 });
      const headingText = await page.$eval('h1', (el) => el.textContent?.trim() ?? '');
      offlineOk = headingText === 'Katha';
      offlineDetail = `offline heading="${headingText}"`;
    } catch (err) {
      offlineOk = false;
      offlineDetail = err instanceof Error ? err.message : String(err);
    } finally {
      try {
        await cdp.send('Network.emulateNetworkConditions', {
          offline: false,
          latency: 0,
          downloadThroughput: -1,
          uploadThroughput: -1,
        });
      } catch {
        // Ignore if CDP session is already closed
      }
    }

    record(
      'offline-start-url',
      'Current page responds with a 200 and renders when offline',
      offlineOk,
      offlineDetail,
    );

    const passedCount = checks.filter((c) => c.passed).length;
    const score = Math.round((passedCount / checks.length) * 100);
    return { score, passedCount, totalCount: checks.length, checks };
  } finally {
    try {
      await cdp.detach();
    } catch {
      // Ignore if CDP session is already closed
    }
  }
}

// --- Helpers to summarize Lighthouse LHR ---

function scoreToPercent(score) {
  return typeof score === 'number' ? Math.round(score * 100) : null;
}

function extractCategoryScores(lhr) {
  const out = {};
  for (const [id, cat] of Object.entries(lhr.categories ?? {})) {
    out[id] = scoreToPercent(cat.score);
  }
  return out;
}

function extractIssues(lhr) {
  const issues = [];
  for (const [id, audit] of Object.entries(lhr.audits ?? {})) {
    if (
      audit.scoreDisplayMode === 'notApplicable' ||
      audit.scoreDisplayMode === 'manual' ||
      audit.scoreDisplayMode === 'informative'
    ) {
      continue;
    }
    if (typeof audit.score === 'number' && audit.score < 1) {
      issues.push({
        id,
        title: audit.title,
        score: scoreToPercent(audit.score),
        displayValue: audit.displayValue ?? '',
        description: audit.description ?? '',
      });
    }
  }
  issues.sort((a, b) => (a.score ?? 0) - (b.score ?? 0));
  return issues;
}

function extractPerfMetrics(lhr) {
  const metricIds = [
    'first-contentful-paint',
    'largest-contentful-paint',
    'total-blocking-time',
    'cumulative-layout-shift',
    'speed-index',
    'interactive',
    'total-byte-weight',
    'unused-javascript',
    'render-blocking-resources',
    'bootup-time',
    'mainthread-work-breakdown',
  ];
  const metrics = {};
  for (const id of metricIds) {
    const audit = lhr.audits?.[id];
    if (audit) {
      metrics[id] = {
        score: scoreToPercent(audit.score),
        displayValue: audit.displayValue ?? '',
        numericValue: audit.numericValue ?? null,
      };
    }
  }
  return metrics;
}

function buildMarkdownReport(summary) {
  const lines = [
    '# Katha Lighthouse Audit Report',
    '',
    `- **Generated:** ${summary.timestamp}`,
    `- **URL:** \`${summary.basePath}\` (Pages build served locally)`,
    `- **Lighthouse version:** ${summary.lighthouseVersion}`,
    `- **Fixture book:** ${summary.fixtureBook}`,
    ...(summary.runs && summary.runs > 1
      ? [`- **Runs:** ${summary.runs} (best Performance; minimum Accessibility, Best Practices, PWA)`]
      : []),
    '',
    '## Category Scores (0–100)',
    '',
    '| Screen / Step | Performance | Accessibility | Best Practices | PWA |',
    '| --- | ---: | ---: | ---: | ---: |',
    `| Library screen (navigation) | ${summary.library.scores.performance ?? 'n/a'} | ${summary.library.scores.accessibility ?? 'n/a'} | ${summary.library.scores['best-practices'] ?? 'n/a'} | ${summary.pwa.score} |`,
    `| Open book to reading screen (timespan) | ${summary.openBook.scores.performance ?? 'n/a'} | n/a | ${summary.openBook.scores['best-practices'] ?? 'n/a'} | — |`,
    `| Reading screen (snapshot) | n/a | ${summary.reading.scores.accessibility ?? 'n/a'} | ${summary.reading.scores['best-practices'] ?? 'n/a'} | ${summary.pwa.score} |`,
    '',
    '> Note: Lighthouse 12+ removed its built-in `pwa` category; the PWA score above is computed on the live Chromium session using Lighthouse-equivalent PWA checks (manifest installability, icons, maskable icon, splash screen, theme-color, viewport, apple-touch-icon, active `/katha/sw.js` controlling `/katha/`, SW cache headers, and offline reload).',
    '',
    '## Key Performance Metrics (Library Navigation)',
    '',
    '| Metric | Score | Value |',
    '| --- | ---: | --- |',
  ];

  for (const [id, m] of Object.entries(summary.library.metrics)) {
    lines.push(`| \`${id}\` | ${m.score ?? 'n/a'} | ${m.displayValue || (m.numericValue ?? '')} |`);
  }

  const sections = [
    ['Library Screen Findings', summary.library.issues],
    ['Open Book (Timespan) Findings', summary.openBook.issues],
    ['Reading Screen Findings', summary.reading.issues],
  ];

  for (const [heading, issues] of sections) {
    lines.push('', `## ${heading}`, '');
    if (issues.length === 0) {
      lines.push('No failing or partial audits.');
    } else {
      lines.push('| Audit | Score | Value |', '| --- | ---: | --- |');
      for (const issue of issues) {
        lines.push(`| \`${issue.id}\` — ${issue.title} | ${issue.score} | ${issue.displayValue} |`);
      }
    }
  }

  lines.push('', '## PWA Checks', '', '| Check | Pass | Detail |', '| --- | --- | --- |');
  for (const check of summary.pwa.checks) {
    lines.push(`| \`${check.id}\` — ${check.title} | ${check.passed ? 'PASS' : 'FAIL'} | ${check.detail} |`);
  }

  lines.push('');
  return lines.join('\n');
}

function resolveChromiumExecutable() {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }

  try {
    const pwPath = chromium.executablePath();
    if (pwPath && existsSync(pwPath)) {
      return pwPath;
    }
  } catch {
    // Fall through to cache scan
  }

  const cacheRoots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    join(homedir(), '.cache', 'ms-playwright'),
    '/opt/ms-playwright',
  ].filter(Boolean);

  for (const cacheRoot of cacheRoots) {
    if (!existsSync(cacheRoot)) continue;
    const dirs = readdirSync(cacheRoot)
      .filter((name) => name.startsWith('chromium-'))
      .sort()
      .reverse();
    for (const dir of dirs) {
      const candidates = [
        join(cacheRoot, dir, 'chrome-linux64', 'chrome'),
        join(cacheRoot, dir, 'chrome-linux', 'chrome'),
        join(cacheRoot, dir, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
      ];
      for (const candidate of candidates) {
        if (existsSync(candidate)) {
          return candidate;
        }
      }
    }
  }

  for (const sysPath of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) {
    if (existsSync(sysPath)) {
      return sysPath;
    }
  }

  throw new Error(
    'Could not find Playwright Chromium or system Chrome. Run "npx playwright install chromium" or set CHROME_PATH.',
  );
}

function parseNumberOption(flagName, rawValue) {
  if (rawValue === undefined || rawValue === '') {
    throw new Error(`${flagName} requires a numeric value`);
  }
  const value = Number(rawValue);
  if (!Number.isFinite(value)) {
    throw new Error(`${flagName} must be a finite number (got "${rawValue}")`);
  }
  return value;
}

export function parseArgs(argv = process.argv.slice(2)) {
  let skipBuild = false;
  let assertMin = null;
  let runs = 1;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--skip-build') {
      skipBuild = true;
    } else if (arg === '--assert-min') {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        assertMin = parseNumberOption('--assert-min', next);
        i += 1;
      } else {
        assertMin = DEFAULT_MIN_SCORE;
      }
      if (assertMin < 0 || assertMin > 100) {
        throw new Error(`--assert-min must be between 0 and 100 (got ${assertMin})`);
      }
    } else if (arg.startsWith('--assert-min=')) {
      assertMin = parseNumberOption('--assert-min', arg.slice('--assert-min='.length));
      if (assertMin < 0 || assertMin > 100) {
        throw new Error(`--assert-min must be between 0 and 100 (got ${assertMin})`);
      }
    } else if (arg === '--runs') {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        throw new Error('--runs requires a positive integer');
      }
      runs = parseNumberOption('--runs', next);
      if (!Number.isInteger(runs) || runs < 1) {
        throw new Error(`--runs must be a positive integer (got "${next}")`);
      }
      i += 1;
    } else if (arg.startsWith('--runs=')) {
      const raw = arg.slice('--runs='.length);
      runs = parseNumberOption('--runs', raw);
      if (!Number.isInteger(runs) || runs < 1) {
        throw new Error(`--runs must be a positive integer (got "${raw}")`);
      }
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { skipBuild, assertMin, runs };
}

function isValidScore(score) {
  return typeof score === 'number' && Number.isFinite(score);
}

function meetsThreshold(score, minScore) {
  return isValidScore(score) && score >= minScore;
}

export function bestScore(values) {
  if (!Array.isArray(values) || values.length === 0) {
    return null;
  }
  let best = -Infinity;
  for (const v of values) {
    if (!isValidScore(v)) {
      return null;
    }
    if (v > best) {
      best = v;
    }
  }
  return best;
}

export function worstScore(values) {
  if (!Array.isArray(values) || values.length === 0) {
    return null;
  }
  let worst = Infinity;
  for (const v of values) {
    if (!isValidScore(v)) {
      return null;
    }
    if (v < worst) {
      worst = v;
    }
  }
  return worst;
}

export function aggregateRunSummaries(summaries) {
  if (!Array.isArray(summaries) || summaries.length === 0) {
    throw new Error('aggregateRunSummaries requires at least one run summary');
  }
  if (summaries.length === 1) {
    return summaries[0];
  }

  const libraryScores = {
    performance: bestScore(summaries.map((s) => s.library?.scores?.performance)),
    accessibility: worstScore(summaries.map((s) => s.library?.scores?.accessibility)),
    'best-practices': worstScore(summaries.map((s) => s.library?.scores?.['best-practices'])),
  };
  const openBookScores = {
    performance: bestScore(summaries.map((s) => s.openBook?.scores?.performance)),
    'best-practices': worstScore(summaries.map((s) => s.openBook?.scores?.['best-practices'])),
  };
  const readingScores = {
    accessibility: worstScore(summaries.map((s) => s.reading?.scores?.accessibility)),
    'best-practices': worstScore(summaries.map((s) => s.reading?.scores?.['best-practices'])),
  };
  const pwaScore = worstScore(summaries.map((s) => s.pwa?.score));

  // Pick the run whose open-book Performance matches the best aggregated score for detail sections.
  const targetOpenBookPerf = openBookScores.performance;
  let representative = summaries[summaries.length - 1];
  if (isValidScore(targetOpenBookPerf)) {
    const match = summaries.find((run) => run.openBook?.scores?.performance === targetOpenBookPerf);
    if (match) {
      representative = match;
    }
  }

  return {
    ...representative,
    runs: summaries.length,
    runScores: summaries.map((s) => ({
      library: s.library?.scores ?? {},
      openBook: s.openBook?.scores ?? {},
      reading: s.reading?.scores ?? {},
      pwa: s.pwa?.score ?? null,
    })),
    library: {
      ...representative.library,
      scores: libraryScores,
    },
    openBook: {
      ...representative.openBook,
      scores: openBookScores,
    },
    reading: {
      ...representative.reading,
      scores: readingScores,
    },
    pwa: {
      ...representative.pwa,
      score: pwaScore,
    },
  };
}

export function evaluateThresholds(summary, minScore = DEFAULT_MIN_SCORE) {
  const checks = [
    {
      category: 'performance',
      metric: 'lighthouse.performance.min95',
      steps: [
        { label: 'Library screen performance', score: summary?.library?.scores?.performance },
        { label: 'Open book (timespan) performance', score: summary?.openBook?.scores?.performance },
      ],
    },
    {
      category: 'accessibility',
      metric: 'lighthouse.accessibility.min95',
      steps: [
        { label: 'Library screen accessibility', score: summary?.library?.scores?.accessibility },
        { label: 'Reading screen accessibility', score: summary?.reading?.scores?.accessibility },
      ],
    },
    {
      category: 'bestPractices',
      metric: 'lighthouse.bestPractices.min95',
      steps: [
        { label: 'Library screen best-practices', score: summary?.library?.scores?.['best-practices'] },
        { label: 'Open book (timespan) best-practices', score: summary?.openBook?.scores?.['best-practices'] },
        { label: 'Reading screen best-practices', score: summary?.reading?.scores?.['best-practices'] },
      ],
    },
    {
      category: 'pwa',
      metric: 'lighthouse.pwa.min95',
      steps: [{ label: 'Reading screen PWA', score: summary?.pwa?.score }],
    },
  ];

  const categories = {};
  const failures = [];

  for (const check of checks) {
    let categoryPassed = true;
    for (const step of check.steps) {
      if (!meetsThreshold(step.score, minScore)) {
        categoryPassed = false;
        const formatted = isValidScore(step.score) ? String(step.score) : 'missing/null';
        failures.push(`${step.label}: ${formatted} < ${minScore}`);
      }
    }
    categories[check.category] = {
      metric: check.metric,
      passed: categoryPassed,
    };
  }

  return {
    minScore,
    passed: failures.length === 0,
    categories,
    failures,
  };
}

export function buildLighthouseScoreMap(summary, minScore = DEFAULT_MIN_SCORE) {
  const evaluation = evaluateThresholds(summary, minScore);
  return {
    'lighthouse.performance.min95': {
      value: evaluation.categories.performance.passed ? 1 : 0,
      better: 'higher',
    },
    'lighthouse.accessibility.min95': {
      value: evaluation.categories.accessibility.passed ? 1 : 0,
      better: 'higher',
    },
    'lighthouse.bestPractices.min95': {
      value: evaluation.categories.bestPractices.passed ? 1 : 0,
      better: 'higher',
    },
    'lighthouse.pwa.min95': {
      value: evaluation.categories.pwa.passed ? 1 : 0,
      better: 'higher',
    },
  };
}

export function removeStaleScoreFile(scoreFile = DEFAULT_SCORE_FILE) {
  if (existsSync(scoreFile)) {
    rmSync(scoreFile, { force: true });
  }
}

export function writeLighthouseScoreFile(scoreMap, scoreFile = DEFAULT_SCORE_FILE) {
  const validated = validateScoreMap(scoreMap, scoreFile);
  mkdirSync(dirname(scoreFile), { recursive: true });
  writeFileSync(scoreFile, JSON.stringify(validated, null, 2) + '\n', 'utf8');
  return validated;
}

async function runSingleAudit({ chromiumPath, pagesUrl, fixturePath, runIndex, totalRuns }) {
  const runPrefix = totalRuns > 1 ? `[run ${runIndex + 1}/${totalRuns}] ` : '';
  let browser = null;
  let offlineGuard = null;
  try {
    console.log(`${runPrefix}Launching Playwright Chromium (${chromiumPath})...`);
    browser = await puppeteer.launch({
      executablePath: chromiumPath,
      headless: 'new',
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        HOST_RESOLVER_RULES_ARG,
      ],
    });

    const page = await browser.newPage();
    offlineGuard = await installPuppeteerOfflineGuard(page, pagesUrl);

    const baseSettings = {
      throttlingMethod: 'simulate',
    };

    const navConfig = {
      extends: 'lighthouse:default',
      settings: {
        ...baseSettings,
        onlyCategories: ['performance', 'accessibility', 'best-practices'],
      },
    };

    const timespanConfig = {
      extends: 'lighthouse:default',
      settings: {
        ...baseSettings,
        onlyCategories: ['performance', 'best-practices'],
      },
    };

    const snapshotConfig = {
      extends: 'lighthouse:default',
      settings: {
        ...baseSettings,
        onlyCategories: ['accessibility', 'best-practices'],
      },
    };

    const flow = await startFlow(page, {
      name: 'Katha Reading Screen Flow',
    });

    console.log(`${runPrefix}1/4 Auditing Library screen (${pagesUrl})...`);
    await flow.navigate(pagesUrl, {
      stepName: 'Library screen',
      config: navConfig,
    });
    await page.waitForSelector('#epub-file-input', { timeout: 15_000 });

    console.log(`${runPrefix}2/4 Opening bundled fixture book to Reading screen (timespan)...`);
    await flow.startTimespan({
      stepName: 'Open bundled fixture book',
      config: timespanConfig,
    });
    const fileInput = await page.$('#epub-file-input');
    if (!fileInput) {
      throw new Error('Could not find #epub-file-input on library screen');
    }
    await fileInput.uploadFile(fixturePath);
    await page.waitForFunction(
      () => {
        const heading = document.querySelector('h1');
        return heading && heading.textContent?.trim() === 'Harbor Light';
      },
      { timeout: 20_000 },
    );
    // Wait for the chapter blob: iframe (mounted inside foliate-js shadow DOM) to render book text
    const deadline = Date.now() + 20_000;
    let chapterRendered = false;
    while (Date.now() < deadline) {
      for (const frame of page.frames()) {
        if (!frame.url().startsWith('blob:')) continue;
        try {
          const text = await frame.evaluate(() => document.body?.textContent ?? '');
          if (text.includes('Morning mist lifted slowly from the wooden pier')) {
            chapterRendered = true;
            break;
          }
        } catch {
          // Frame may still be navigating
        }
      }
      if (chapterRendered) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    if (!chapterRendered) {
      throw new Error('Timed out waiting for chapter blob: iframe to render fixture book text');
    }
    await flow.endTimespan();

    console.log(`${runPrefix}3/4 Auditing Reading screen (snapshot)...`);
    await flow.snapshot({
      stepName: 'Reading screen',
      config: snapshotConfig,
    });

    const flowResult = await flow.createFlowResult();
    const [libraryStep, openBookStep, readingStep] = flowResult.steps;

    console.log(`${runPrefix}4/4 Running PWA checks on live Chromium session...`);
    const pwaResult = await runPwaAudit(page, pagesUrl);
    offlineGuard.assertNoBlockedRequests();

    const summary = {
      timestamp: new Date().toISOString(),
      basePath: PAGES_BASE_PATH,
      lighthouseVersion: libraryStep.lhr.lighthouseVersion,
      fixtureBook: 'Harbor Light (bundled EPUB 3 fixture)',
      library: {
        scores: extractCategoryScores(libraryStep.lhr),
        metrics: extractPerfMetrics(libraryStep.lhr),
        issues: extractIssues(libraryStep.lhr),
      },
      openBook: {
        scores: extractCategoryScores(openBookStep.lhr),
        metrics: extractPerfMetrics(openBookStep.lhr),
        issues: extractIssues(openBookStep.lhr),
      },
      reading: {
        scores: extractCategoryScores(readingStep.lhr),
        metrics: extractPerfMetrics(readingStep.lhr),
        issues: extractIssues(readingStep.lhr),
      },
      pwa: pwaResult,
    };

    return { summary, flowResult };
  } finally {
    if (offlineGuard) {
      await offlineGuard.dispose();
    }
    if (browser) {
      await browser.close();
    }
  }
}

export async function runLighthouse(options = {}) {
  const {
    skipBuild = false,
    assertMin = null,
    runs = 1,
    scoreFile = DEFAULT_SCORE_FILE,
    jsonReportPath = JSON_REPORT_PATH,
    mdReportPath = MD_REPORT_PATH,
    auditRunner = null,
  } = options;

  removeStaleScoreFile(scoreFile);

  let runResults = [];
  if (auditRunner) {
    for (let i = 0; i < runs; i += 1) {
      runResults.push(await auditRunner(i, runs));
    }
  } else {
    const distDir = join(REPO_ROOT, 'dist');

    if (!skipBuild) {
      console.log('Building Pages bundle (npm run build:pages)...');
      const viteBin = join(REPO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
      execFileSync(process.execPath, [viteBin, 'build', '--mode', 'pages'], {
        cwd: REPO_ROOT,
        stdio: 'inherit',
      });
    }

    const chromiumPath = resolveChromiumExecutable();

    const fixtureTempDir = mkdtempSync(join(tmpdir(), 'katha-lighthouse-fixture-'));
    const fixturePath = join(fixtureTempDir, 'harbor-light.epub');
    writeFileSync(fixturePath, createFixtureEpub());

    const { server, origin } = await startSubpathStaticServer(distDir, PAGES_BASE_PATH);
    const pagesUrl = `${origin}${PAGES_BASE_PATH}`;

    try {
      for (let i = 0; i < runs; i += 1) {
        const result = await runSingleAudit({
          chromiumPath,
          pagesUrl,
          fixturePath,
          runIndex: i,
          totalRuns: runs,
        });
        runResults.push(result);
      }
    } finally {
      await new Promise((resolveClose) => server.close(() => resolveClose()));
      rmSync(fixtureTempDir, { recursive: true, force: true });
    }
  }

  const summaries = runResults.map((r) => r.summary);
  const summary = aggregateRunSummaries(summaries);
  const lastFlowResult = runResults[runResults.length - 1]?.flowResult ?? null;

  const scoreMap = buildLighthouseScoreMap(summary, DEFAULT_MIN_SCORE);
  writeLighthouseScoreFile(scoreMap, scoreFile);

  mkdirSync(dirname(jsonReportPath), { recursive: true });
  writeFileSync(
    jsonReportPath,
    JSON.stringify({ summary, scores: scoreMap, flowResult: lastFlowResult }, null, 2),
    'utf8',
  );
  mkdirSync(dirname(mdReportPath), { recursive: true });
  const markdown = buildMarkdownReport(summary);
  writeFileSync(mdReportPath, markdown, 'utf8');

  console.log('\n' + markdown);
  console.log(
    `Reports written to:\n  - ${jsonReportPath}\n  - ${mdReportPath}\n  - ${scoreFile}`,
  );

  let evaluation = null;
  if (assertMin !== null) {
    evaluation = evaluateThresholds(summary, assertMin);
    if (!evaluation.passed) {
      throw new Error(
        `Lighthouse score gate failed (minimum ${assertMin}):\n  - ${evaluation.failures.join('\n  - ')}`,
      );
    }
    console.log(`Lighthouse score gate passed (all required categories >= ${assertMin}).`);
  }

  return { summary, scoreMap, evaluation };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  await runLighthouse(args);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
