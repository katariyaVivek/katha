#!/usr/bin/env node
/**
 * Local benchmark for EPUB open performance (`npm run bench:open`).
 *
 * Builds Katha's GitHub Pages bundle (base `/katha/`), serves it locally under `/katha/`,
 * generates a realistic ~1 MB EPUB in memory (40 chapters, 12 PNG images, 2 CSS stylesheets),
 * and measures over >= 5 runs in Playwright's Chromium:
 *   1. Cold import of the 1 MB EPUB (open action -> `katha:first-page-rendered` mark)
 *   2. Library reopen of the 1 MB EPUB (click saved book -> `katha:first-page-rendered` mark)
 *   3. 'Open book' Lighthouse timespan (Performance score & Total Blocking Time)
 *
 * Reports median and worst for each metric.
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
import { deflateRawSync, deflateSync } from 'node:zlib';
import { startFlow } from 'lighthouse';
import { chromium } from 'playwright-core';
import puppeteer from 'puppeteer-core';
import { validateScoreMap } from './score-schema.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const PAGES_BASE_PATH = '/katha/';
const REPORTS_DIR = join(REPO_ROOT, 'reports');
const JSON_REPORT_PATH = join(REPORTS_DIR, 'bench-open.json');
export const DEFAULT_RUNS = 5;
export const DEFAULT_MAX_MS = 1000;
export const DEFAULT_SCORE_FILE = join(REPO_ROOT, '.scores', 'bench-open.json');
export const HOST_RESOLVER_RULES_ARG =
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost, EXCLUDE [::1]';

const ALLOWED_PROTOCOLS = new Set(['data:', 'blob:', 'about:']);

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

export async function installPlaywrightOfflineGuard(context, allowedOrigin) {
  const blockedUrls = [];

  await context.route('**/*', async (route) => {
    const reqUrl = route.request().url();
    if (isAllowedRequestUrl(reqUrl, allowedOrigin)) {
      await route.continue();
      return;
    }
    blockedUrls.push(reqUrl);
    await route.abort('blockedbyclient');
  });

  await context.routeWebSocket('**/*', (ws) => {
    const wsUrl = ws.url();
    if (isAllowedWebSocketUrl(wsUrl, allowedOrigin)) {
      ws.connectToServer();
      return;
    }
    blockedUrls.push(wsUrl);
    void ws.close({ code: 1008, reason: 'Blocked by bench-open offline guard' });
  });

  return {
    blockedUrls,
    assertNoBlockedRequests() {
      if (blockedUrls.length > 0) {
        throw new Error(`Blocked outbound network request(s): ${blockedUrls.join(', ')}`);
      }
    },
  };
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

// --- Minimal ZIP + PNG + realistic 1 MB EPUB generator ---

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

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

/**
 * Generates a valid, browser-decodable RGB PNG with deterministic pseudo-random
 * pixel data so its compressed size closely approximates a photographic illustration.
 */
function createRealisticPng(width, height, seed) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);
  let state = (seed * 2654435761) >>> 0;
  for (let y = 0; y < height; y++) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter type None
    for (let x = 0; x < width * 3; x++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      raw[rowStart + 1 + x] = (state >>> 24) & 0xff;
    }
  }

  const idat = deflateSync(raw, { level: 6 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export const BENCH_BOOK_TITLE = 'The Saltwater Almanac';
export const BENCH_FIRST_PAGE_SNIPPET =
  'Morning fog drifted across the basalt quay as Mira adjusted the brass sextant';

/**
 * Generates a realistic ~1 MB EPUB 3 book in memory with:
 * - 40 XHTML chapters containing varied prose, dialogue, headings, and figure references
 * - 12 embedded RGB PNG plates (~78 KB each)
 * - 2 CSS stylesheets
 * - Full OPF manifest/spine and EPUB 3 navigation document
 */
export function createOneMegabyteEpub() {
  const chapterCount = 40;
  const imageCount = 12;

  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const bookCss = `
body {
  font-family: Georgia, "Times New Roman", serif;
  line-height: 1.65;
  margin: 0;
  padding: 0 1em;
}
h1, h2 {
  font-weight: 600;
  line-height: 1.25;
  margin: 1.4em 0 0.6em;
  page-break-after: avoid;
}
p {
  margin: 0 0 0.85em;
  text-indent: 1.25em;
}
p.first {
  text-indent: 0;
}
blockquote.log-entry {
  margin: 1em 1.5em;
  padding: 0.6em 1em;
  border-left: 3px solid #6b5b47;
  font-style: italic;
}
figure.plate {
  margin: 1.25em auto;
  text-align: center;
  page-break-inside: avoid;
}
figure.plate img {
  max-width: 100%;
  height: auto;
}
figure.plate figcaption {
  font-size: 0.9em;
  margin-top: 0.4em;
}
`.trim();

  const typographyCss = `
.chapter-number {
  letter-spacing: 0.12em;
  text-transform: uppercase;
  font-size: 0.85em;
}
.dialogue {
  hanging-punctuation: first;
}
.ornament {
  text-align: center;
  margin: 1.5em 0;
  letter-spacing: 0.4em;
}
table.tide-table {
  width: 100%;
  border-collapse: collapse;
  margin: 1em 0;
  font-size: 0.92em;
}
table.tide-table th, table.tide-table td {
  border: 1px solid #999;
  padding: 0.35em 0.5em;
  text-align: left;
}
`.trim();

  const manifestItems = [
    `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
    `<item id="css-book" href="styles/book.css" media-type="text/css"/>`,
    `<item id="css-typo" href="styles/typography.css" media-type="text/css"/>`,
  ];
  const spineItems = [];
  const navItems = [];
  const entries = [
    { name: 'mimetype', data: 'application/epub+zip', store: true },
    { name: 'META-INF/container.xml', data: containerXml },
    { name: 'OEBPS/styles/book.css', data: bookCss },
    { name: 'OEBPS/styles/typography.css', data: typographyCss },
  ];

  // 12 realistic ~85 KB PNG plates (168x168 RGB random pixels -> ~85 KB compressed each)
  for (let i = 1; i <= imageCount; i++) {
    const id = `plate-${String(i).padStart(2, '0')}`;
    const href = `images/plate-${String(i).padStart(2, '0')}.png`;
    manifestItems.push(`<item id="${id}" href="${href}" media-type="image/png"/>`);
    entries.push({
      name: `OEBPS/${href}`,
      data: createRealisticPng(168, 168, i * 97 + 13),
    });
  }

  const locations = [
    'North Breakwater',
    'Lantern Point',
    'Kelp Sound',
    'Oyster Shoal',
    'Cedar Cove',
    'Saltmarsh Reach',
    'Tern Island',
    'Driftwood Spit',
  ];
  const speakers = ['Mira', 'Tomas', 'Nadia', 'Henrik', 'Sora', 'Darius'];

  for (let ch = 1; ch <= chapterCount; ch++) {
    const chNum = String(ch).padStart(2, '0');
    const id = `ch-${chNum}`;
    const href = `chapters/chapter-${chNum}.xhtml`;
    const place = locations[(ch - 1) % locations.length];
    const title = `Chapter ${ch}: ${place}`;

    manifestItems.push(`<item id="${id}" href="${href}" media-type="application/xhtml+xml"/>`);
    spineItems.push(`<itemref idref="${id}"/>`);
    navItems.push(`        <li><a href="${href}">${title}</a></li>`);

    const paragraphs = [];
    if (ch === 1) {
      paragraphs.push(
        `<p class="first">${BENCH_FIRST_PAGE_SNIPPET} while the harbor bell tolled six times across the water.</p>`,
      );
    } else {
      paragraphs.push(
        `<p class="first">Day ${ch} opened along ${place} under a high silver swell, with timber skiffs moored in tidy rows beside the stone slipway.</p>`,
      );
    }

    if (ch <= imageCount) {
      const plateNum = String(ch).padStart(2, '0');
      paragraphs.push(
        `<figure class="plate"><img src="../images/plate-${plateNum}.png" alt="Harbor survey plate ${ch} for ${place}" width="168" height="168"/><figcaption>Plate ${ch}: Sounding chart near ${place}.</figcaption></figure>`,
      );
    }

    for (let p = 1; p <= 28; p++) {
      const speakerA = speakers[(ch + p) % speakers.length];
      const speakerB = speakers[(ch + p + 2) % speakers.length];
      if (p % 3 === 0) {
        paragraphs.push(
          `<p class="dialogue">"Check the barometer before the squall reaches ${place}, entry ${ch}.${p}," said ${speakerA}, folding the waxed canvas chart beside the lantern.</p>`,
        );
      } else if (p % 3 === 1) {
        paragraphs.push(
          `<p class="dialogue">"The sounding line reads fourteen fathoms and steady," ${speakerB} replied, marking the slate with chalk as the tide shifted past buoy ${p}.</p>`,
        );
      } else {
        paragraphs.push(
          `<p>Along the outer quay of ${place}, salt crusted the iron bollards while the ferry crew tallied crates of cedar planking, brass fittings, and dry provisions for passage ${ch}-${p}. Every ledger line carried the date, wind bearing, and water depth measured at slack tide.</p>`,
        );
      }
    }

    const chapterXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head>
    <title>${title}</title>
    <link rel="stylesheet" type="text/css" href="../styles/book.css"/>
    <link rel="stylesheet" type="text/css" href="../styles/typography.css"/>
  </head>
  <body>
    <p class="chapter-number">Section ${ch}</p>
    <h1>${title}</h1>
    ${paragraphs.join('\n    ')}
  </body>
</html>`;

    entries.push({ name: `OEBPS/${href}`, data: chapterXhtml });
  }

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:22222222-3333-4444-8555-666666666666</dc:identifier>
    <dc:title>${BENCH_BOOK_TITLE}</dc:title>
    <dc:creator>Nadia Sen</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    ${manifestItems.join('\n    ')}
  </manifest>
  <spine>
    ${spineItems.join('\n    ')}
  </spine>
</package>`;

  const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Contents</title></head>
  <body>
    <nav epub:type="toc">
      <h1>Contents</h1>
      <ol>
${navItems.join('\n')}
      </ol>
    </nav>
  </body>
</html>`;

  entries.push(
    { name: 'OEBPS/content.opf', data: contentOpf },
    { name: 'OEBPS/nav.xhtml', data: navXhtml },
  );

  return buildZip(entries);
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

function resolveChromiumExecutable() {
  if (process.env.PW_CHROMIUM_PATH && existsSync(process.env.PW_CHROMIUM_PATH)) {
    return process.env.PW_CHROMIUM_PATH;
  }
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
    'Could not find Playwright Chromium or system Chrome. Run "npx playwright install chromium" or set PW_CHROMIUM_PATH.',
  );
}

function computeStats(values, { lowerIsBetter = true } = {}) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const worst = lowerIsBetter ? sorted[sorted.length - 1] : sorted[0];
  const best = lowerIsBetter ? sorted[0] : sorted[sorted.length - 1];
  return {
    median: Math.round(median * 10) / 10,
    worst: Math.round(worst * 10) / 10,
    best: Math.round(best * 10) / 10,
    runs: values.map((v) => Math.round(v * 10) / 10),
  };
}

async function waitForFirstPageMarkAndReadable(page, expectedTitle, expectedSnippet) {
  // Wait for the app's performance mark indicating the first section rendered & reader is visible
  const markDurationMs = await page.waitForFunction(
    (title) => {
      const heading = document.querySelector('h1');
      const readerView = document.getElementById('reader-view');
      if (!heading || heading.textContent?.trim() !== title) return null;
      if (!readerView || readerView.hidden) return null;
      const measures = performance.getEntriesByName('katha:open-to-first-page', 'measure');
      const latest = measures[measures.length - 1];
      return latest ? latest.duration : null;
    },
    expectedTitle,
    { timeout: 20_000, polling: 'raf' },
  );
  const durationMs = await markDurationMs.jsonValue();

  // Confirm the rendered chapter blob: iframe actually contains readable first-page text
  let readable = false;
  for (const frame of page.frames()) {
    if (!frame.url().startsWith('blob:')) continue;
    try {
      const text = await frame.evaluate(() => document.body?.textContent ?? '');
      if (text.includes(expectedSnippet)) {
        readable = true;
        break;
      }
    } catch {
      // Frame may have detached
    }
  }
  if (!readable) {
    throw new Error('katha:first-page-rendered fired before chapter iframe text was readable');
  }
  return durationMs;
}

async function benchmarkColdAndReopen(chromiumPath, pagesUrl, epubPath, runs) {
  const coldRuns = [];
  const reopenRuns = [];

  const browser = await chromium.launch({
    executablePath: chromiumPath,
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      HOST_RESOLVER_RULES_ARG,
    ],
  });

  try {
    for (let i = 0; i < runs; i++) {
      // Fresh context per run so IndexedDB and caches start clean for cold import
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      try {
        const offlineGuard = await installPlaywrightOfflineGuard(context, pagesUrl);
        const page = await context.newPage();
        await page.goto(pagesUrl, { waitUntil: 'load' });
        await page.waitForSelector('#epub-file-input', { state: 'attached', timeout: 15_000 });

        // 1) Cold import of 1 MB EPUB
        await page.setInputFiles('#epub-file-input', epubPath);
        const coldMs = await waitForFirstPageMarkAndReadable(
          page,
          BENCH_BOOK_TITLE,
          BENCH_FIRST_PAGE_SNIPPET,
        );
        coldRuns.push(coldMs);

        // Ensure the book is persisted in IndexedDB before returning to the library for reopen
        await page.waitForFunction(
          () => {
            const status = document.getElementById('status-region');
            return Boolean(status?.textContent?.includes('saved to your library'));
          },
          null,
          { timeout: 15_000 },
        );

        // Return to library view
        await page.click('#back-to-library');
        const openBookBtn = page
          .locator(`#book-list button[data-action="read"][aria-label="Read ${BENCH_BOOK_TITLE}"]`)
          .first();
        await openBookBtn.waitFor({ state: 'visible', timeout: 15_000 });

        // 2) Reopen 1 MB EPUB from IndexedDB library
        await openBookBtn.click();
        const reopenMs = await waitForFirstPageMarkAndReadable(
          page,
          BENCH_BOOK_TITLE,
          BENCH_FIRST_PAGE_SNIPPET,
        );
        reopenRuns.push(reopenMs);

        offlineGuard.assertNoBlockedRequests();
        console.log(
          `  Run ${i + 1}/${runs}: cold=${coldMs.toFixed(1)} ms, reopen=${reopenMs.toFixed(1)} ms`,
        );
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }

  return {
    coldOpenMs: computeStats(coldRuns, { lowerIsBetter: true }),
    reopenMs: computeStats(reopenRuns, { lowerIsBetter: true }),
  };
}

async function benchmarkLighthouseOpenBook(chromiumPath, pagesUrl, epubPath, runs) {
  const perfScores = [];
  const tbtValues = [];
  const clsValues = [];

  for (let i = 0; i < runs; i++) {
    const browser = await puppeteer.launch({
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
    let offlineGuard = null;
    try {
      const page = await browser.newPage();
      offlineGuard = await installPuppeteerOfflineGuard(page, pagesUrl);
      await page.goto(pagesUrl, { waitUntil: 'load' });
      await page.waitForSelector('#epub-file-input', { timeout: 15_000 });

      const flow = await startFlow(page, { name: `Open book timespan run ${i + 1}` });
      await flow.startTimespan({
        stepName: 'Open 1 MB EPUB to reading screen',
        config: {
          extends: 'lighthouse:default',
          settings: {
            throttlingMethod: 'simulate',
            onlyCategories: ['performance'],
          },
        },
      });

      const fileInput = await page.$('#epub-file-input');
      if (!fileInput) {
        throw new Error('Could not find #epub-file-input');
      }
      await fileInput.uploadFile(epubPath);
      await page.waitForFunction(
        (title) => {
          const heading = document.querySelector('h1');
          const readerView = document.getElementById('reader-view');
          if (!heading || heading.textContent?.trim() !== title) return false;
          if (!readerView || readerView.hidden) return false;
          const measures = performance.getEntriesByName('katha:open-to-first-page', 'measure');
          return measures.length > 0;
        },
        { timeout: 20_000 },
        BENCH_BOOK_TITLE,
      );
      await flow.endTimespan();

      const flowResult = await flow.createFlowResult();
      offlineGuard.assertNoBlockedRequests();
      const lhr = flowResult.steps[0].lhr;
      const perfScore = Math.round((lhr.categories.performance.score ?? 0) * 100);
      const tbtMs = lhr.audits['total-blocking-time']?.numericValue ?? 0;
      const cls = lhr.audits['cumulative-layout-shift']?.numericValue ?? 0;

      perfScores.push(perfScore);
      tbtValues.push(tbtMs);
      clsValues.push(cls);

      console.log(
        `  Lighthouse timespan ${i + 1}/${runs}: perf=${perfScore}, TBT=${tbtMs.toFixed(0)} ms, CLS=${cls.toFixed(3)}`,
      );
    } finally {
      if (offlineGuard) {
        await offlineGuard.dispose();
      }
      await browser.close();
    }
  }

  return {
    performanceScore: computeStats(perfScores, { lowerIsBetter: false }),
    totalBlockingTimeMs: computeStats(tbtValues, { lowerIsBetter: true }),
    cumulativeLayoutShift: computeStats(clsValues, { lowerIsBetter: true }),
  };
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

export function parseBenchOpenArgs(argv = process.argv.slice(2)) {
  let runs = DEFAULT_RUNS;
  let skipBuild = false;
  let skipLighthouse = false;
  let assertMaxMs = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--skip-build') {
      skipBuild = true;
    } else if (arg === '--skip-lighthouse') {
      skipLighthouse = true;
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
    } else if (arg === '--assert-max-ms') {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        throw new Error('--assert-max-ms requires a positive number');
      }
      assertMaxMs = parseNumberOption('--assert-max-ms', next);
      if (assertMaxMs <= 0) {
        throw new Error(`--assert-max-ms must be greater than 0 (got ${assertMaxMs})`);
      }
      i += 1;
    } else if (arg.startsWith('--assert-max-ms=')) {
      const raw = arg.slice('--assert-max-ms='.length);
      assertMaxMs = parseNumberOption('--assert-max-ms', raw);
      if (assertMaxMs <= 0) {
        throw new Error(`--assert-max-ms must be greater than 0 (got ${assertMaxMs})`);
      }
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { runs, skipBuild, skipLighthouse, assertMaxMs };
}

function isValidDuration(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

export function evaluateOpenThresholds(summary, maxMs = DEFAULT_MAX_MS) {
  const coldMedian = summary?.coldOpenMs?.median;
  const reopenMedian = summary?.reopenMs?.median;

  const coldPassed = isValidDuration(coldMedian) && coldMedian < maxMs;
  const reopenPassed = isValidDuration(reopenMedian) && reopenMedian < maxMs;
  const failures = [];

  if (!coldPassed) {
    const formatted = isValidDuration(coldMedian) ? `${coldMedian} ms` : 'missing/invalid';
    failures.push(`Cold import median: ${formatted} (expected < ${maxMs} ms)`);
  }
  if (!reopenPassed) {
    const formatted = isValidDuration(reopenMedian) ? `${reopenMedian} ms` : 'missing/invalid';
    failures.push(`Library reopen median: ${formatted} (expected < ${maxMs} ms)`);
  }

  return {
    maxMs,
    passed: failures.length === 0,
    coldPassed,
    reopenPassed,
    failures,
  };
}

export function buildBenchOpenScoreMap(summary, maxMs = DEFAULT_MAX_MS) {
  const evaluation = evaluateOpenThresholds(summary, maxMs);
  return {
    'benchOpen.underOneSecond': {
      value: evaluation.passed ? 1 : 0,
      better: 'higher',
    },
  };
}

export function removeStaleScoreFile(scoreFile = DEFAULT_SCORE_FILE) {
  if (existsSync(scoreFile)) {
    rmSync(scoreFile, { force: true });
  }
}

export function writeBenchOpenScoreFile(scoreMap, scoreFile = DEFAULT_SCORE_FILE) {
  const validated = validateScoreMap(scoreMap, scoreFile);
  mkdirSync(dirname(scoreFile), { recursive: true });
  writeFileSync(scoreFile, JSON.stringify(validated, null, 2) + '\n', 'utf8');
  return validated;
}

export async function runBenchOpen(options = {}) {
  const {
    runs = DEFAULT_RUNS,
    skipBuild = false,
    skipLighthouse = false,
    assertMaxMs = null,
    scoreFile = DEFAULT_SCORE_FILE,
    jsonReportPath = JSON_REPORT_PATH,
    openRunner = null,
    lighthouseRunner = null,
  } = options;

  if (assertMaxMs !== null) {
    removeStaleScoreFile(scoreFile);
  }

  let epubBytes = 0;
  let openMetrics;
  let lighthouseMetrics = null;

  if (openRunner) {
    const result = await openRunner(runs);
    openMetrics = { coldOpenMs: result.coldOpenMs, reopenMs: result.reopenMs };
    epubBytes = result.epubBytes ?? 0;
    if (!skipLighthouse && lighthouseRunner) {
      lighthouseMetrics = await lighthouseRunner(runs);
    }
  } else {
    const distDir = join(REPO_ROOT, 'dist');

    if (!skipBuild) {
      console.log('Building Pages bundle (vite build --mode pages)...');
      const viteBin = join(REPO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
      execFileSync(process.execPath, [viteBin, 'build', '--mode', 'pages'], {
        cwd: REPO_ROOT,
        stdio: 'inherit',
      });
    }

    const chromiumPath = resolveChromiumExecutable();
    const epubBuf = createOneMegabyteEpub();
    epubBytes = epubBuf.byteLength;
    const tempDir = mkdtempSync(join(tmpdir(), 'katha-bench-open-'));
    const epubPath = join(tempDir, 'saltwater-almanac-1mb.epub');
    writeFileSync(epubPath, epubBuf);

    const { server, origin } = await startSubpathStaticServer(distDir, PAGES_BASE_PATH);
    const pagesUrl = `${origin}${PAGES_BASE_PATH}`;

    try {
      const epubSizeKb = (epubBuf.byteLength / 1024).toFixed(1);
      console.log(
        `\nBenchmarking 1 MB EPUB (${epubBuf.byteLength.toLocaleString()} bytes / ${epubSizeKb} KiB, 40 chapters, 12 PNGs, 2 CSS)`,
      );
      console.log(`Chromium: ${chromiumPath}`);
      console.log(`Runs per metric: ${runs}\n`);

      const totalSteps = skipLighthouse ? 1 : 2;
      console.log(`1/${totalSteps} Measuring cold import & library reopen...`);
      openMetrics = await benchmarkColdAndReopen(chromiumPath, pagesUrl, epubPath, runs);

      if (!skipLighthouse) {
        console.log(`\n2/${totalSteps} Measuring Lighthouse "open book" timespan...`);
        lighthouseMetrics = await benchmarkLighthouseOpenBook(chromiumPath, pagesUrl, epubPath, runs);
      }
    } finally {
      await new Promise((resolveClose) => server.close(() => resolveClose()));
      rmSync(tempDir, { recursive: true, force: true });
    }
  }

  const summary = {
    timestamp: new Date().toISOString(),
    epubBytes,
    runs,
    coldOpenMs: openMetrics.coldOpenMs,
    reopenMs: openMetrics.reopenMs,
    lighthouseOpenBook: lighthouseMetrics,
  };

  mkdirSync(dirname(jsonReportPath), { recursive: true });
  writeFileSync(jsonReportPath, JSON.stringify(summary, null, 2), 'utf8');

  console.log('\n=== Katha 1 MB EPUB Open Benchmark Summary ===');
  console.log(
    `Cold import (1 MB EPUB):    median ${summary.coldOpenMs.median} ms | worst ${summary.coldOpenMs.worst} ms | runs [${summary.coldOpenMs.runs.join(', ')}] ms`,
  );
  console.log(
    `Library reopen (1 MB EPUB): median ${summary.reopenMs.median} ms | worst ${summary.reopenMs.worst} ms | runs [${summary.reopenMs.runs.join(', ')}] ms`,
  );
  if (summary.lighthouseOpenBook) {
    console.log(
      `Lighthouse open-book Perf:  median ${summary.lighthouseOpenBook.performanceScore.median} | worst ${summary.lighthouseOpenBook.performanceScore.worst}`,
    );
    console.log(
      `Lighthouse open-book TBT:   median ${summary.lighthouseOpenBook.totalBlockingTimeMs.median} ms | worst ${summary.lighthouseOpenBook.totalBlockingTimeMs.worst} ms`,
    );
  }
  console.log(`Report written to ${jsonReportPath}`);

  let evaluation = null;
  let scoreMap = null;
  if (assertMaxMs !== null) {
    evaluation = evaluateOpenThresholds(summary, assertMaxMs);
    scoreMap = buildBenchOpenScoreMap(summary, assertMaxMs);
    writeBenchOpenScoreFile(scoreMap, scoreFile);
    console.log(`Score written to ${scoreFile}`);
    if (!evaluation.passed) {
      throw new Error(
        `1 MB EPUB open latency gate failed (must be < ${assertMaxMs} ms):\n  - ${evaluation.failures.join('\n  - ')}`,
      );
    }
    console.log(`1 MB EPUB open latency gate passed (cold & reopen medians < ${assertMaxMs} ms).`);
  }

  return { summary, evaluation, scoreMap };
}

async function main() {
  const args = parseBenchOpenArgs(process.argv.slice(2));
  await runBenchOpen(args);
}

const isDirectRun =
  process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename);
if (isDirectRun) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
